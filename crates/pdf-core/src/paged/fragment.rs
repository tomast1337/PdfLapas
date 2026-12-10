//! Splits a document laid out as one continuous canvas into pages (CSS Fragmentation 3): at the break the most rules
//! allow, as late on each page as it can, as Chromium does. Pure data: `paged` collects the breaks from Blitz.
//!
//! Each break moves the canvas below it down to the top of the next page (a `Shift`), so the pages cut one stitched
//! canvas end to end and a box broken across them grows by the room each page leaves: its background, border and
//! shadow reach the end of the page (`box-decoration-break: slice`). A row of boxes side by side (a flex line, a grid
//! row, a table row) breaks inside each box at its own place, the content after each break moving to the top of the
//! next page and what follows the row by as much as the row grows, as Chromium's parallel flows do.

use blitz_dom::NodeId;
use kurbo::Rect;

/// The pages a document may have: a box sized in the millions of px would otherwise make millions of pages.
pub(crate) const MAX_PAGES: usize = 10_000;
/// How far a break may pass the end of the page and still fit, for float noise in the layout.
const FIT_EPSILON: f64 = 1e-3;

/// A place the canvas may break between pages, in canvas px.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Break {
    /// Where the content before the break ends: its page shows the canvas down to here.
    pub(crate) end: f64,
    /// Where the content after it starts: the next page shows the canvas from here. A break between siblings skips
    /// the margins between them (an unforced break truncates them; a forced one keeps the next box's).
    pub(crate) start: f64,
    /// Above `end` for a span: the break may fall anywhere from `end` to here, the page then ending and the next
    /// starting at the same place (the empty end of a box taller than its content).
    pub(crate) span_to: f64,
    /// A forced break (`break-before: page` and the like). Chromium prints `left`, `right`, `recto` and `verso` as
    /// `page`, adding no blank page.
    pub(crate) forced: bool,
    /// How many rules the break goes against (`break-inside: avoid` around it, `break-before` or `break-after: avoid`,
    /// `orphans`, `widows`, a cell spanning the rows): the fewer the better, 0 being a break nothing avoids.
    pub(crate) avoid: u32,
    /// The table header the next page repeats at its top, and the footer this page repeats below `end`: canvas rects.
    pub(crate) header: Option<Rect>,
    pub(crate) footer: Option<Rect>,
    /// The border and padding above and below the content of the `box-decoration-break: clone` boxes the break falls
    /// inside: the next page starts the content below the first, this page ends it above the second.
    pub(crate) inset: (f64, f64),
    /// A break forced by a change of page name (CSS Paged Media 3 §6.1): the name of the pages after it ("" for
    /// unnamed) and the box they start with, which finds the break again in a layout at another width.
    pub(crate) page: Option<(String, NodeId)>,
}

impl Break {
    /// A break at `end`, the next page starting at `start`, that nothing forces, avoids or repeats.
    pub(crate) fn at(end: f64, start: f64) -> Self {
        Break {
            end,
            start,
            span_to: end,
            forced: false,
            avoid: 0,
            header: None,
            footer: None,
            inset: (0.0, 0.0),
            page: None,
        }
    }
}

/// Boxes side by side that break inside each at its own place: a flex line, a grid row or a table row.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Row {
    pub(crate) top: f64,
    pub(crate) bottom: f64,
    /// The rules a break inside the row goes against besides its boxes' own (`break-inside: avoid` around it).
    pub(crate) avoid: u32,
    /// The `box-decoration-break: clone` insets around the row (`Break::inset`).
    pub(crate) inset: (f64, f64),
    /// A table row's repeated header and footer (`Break::header`).
    pub(crate) header: Option<Rect>,
    pub(crate) footer: Option<Rect>,
    pub(crate) columns: Vec<Column>,
}

/// A box of a `Row`.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Column {
    /// Its border box's horizontal extent.
    pub(crate) x0: f64,
    pub(crate) x1: f64,
    /// Where its content starts and ends.
    pub(crate) top: f64,
    pub(crate) end: f64,
    /// Its padding and border below the content, which go with the content's last fragment.
    pub(crate) below: f64,
    /// Whether its box reaches the bottom of the row (a stretched flex or grid item, a table cell): its bottom edge then
    /// moves with the row's.
    pub(crate) stretched: bool,
    /// Whether it avoids breaks inside (`break-inside: avoid`): pushing all its content to the next page goes against it.
    pub(crate) avoid: u32,
    /// The places it breaks inside.
    pub(crate) breaks: Vec<Break>,
}

/// How a break moves the canvas: what lies at or below `below` by `by`, and in each column what lies from its own
/// break down by the column's own amount.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Shift {
    /// The top of the page it was made on: it moves nothing above it.
    pub(crate) top: f64,
    pub(crate) below: f64,
    /// Down to where an edge reached from above stays: past `below` when the page ends below where the next one
    /// starts (a collapsed border two table rows share shows on both pages).
    pub(crate) keep: f64,
    /// Where the page's content ends: a shape starting at or below it belongs to what follows the break, and never
    /// shows above `next`, the next page's top.
    pub(crate) cut: f64,
    pub(crate) next: f64,
    pub(crate) by: f64,
    pub(crate) columns: Vec<ColumnShift>,
}

/// How a row's break moves one of its columns: from `from` by `by`, its content to `end`; below that, a stretched
/// column's bottom moves with the row's.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct ColumnShift {
    pub(crate) x0: f64,
    pub(crate) x1: f64,
    pub(crate) from: f64,
    pub(crate) end: f64,
    pub(crate) stretched: bool,
    pub(crate) by: f64,
}

impl Shift {
    /// Where a point at `x`, `y` of the canvas moves (`x` NaN: in no column).
    pub(crate) fn y(&self, x: f64, y: f64) -> f64 {
        if y >= self.below {
            return y + self.by;
        }
        for c in &self.columns {
            if x >= c.x0 && x <= c.x1 && y >= c.from {
                return y + if y <= c.end || !c.stretched { c.by } else { self.by };
            }
        }
        y
    }

    /// Where the point at `x`, `y` of an edge reached from above moves: a box's bottom edge on the cut ends where the
    /// box ends, not where the box below it starts.
    pub(crate) fn y_above(&self, x: f64, y: f64) -> f64 {
        if y > self.keep {
            return y + self.by;
        }
        for c in &self.columns {
            if x >= c.x0 && x <= c.x1 && y > c.from {
                return y + if y <= c.end || !c.stretched { c.by } else { self.by };
            }
        }
        y
    }

    /// Where the point at `x`, `y` of a shape whose top is at `top` moves: an edge reached from above as `y_above`
    /// does, a shape that belongs to what follows the break with it. `top` NaN: the copy of a shape the page above
    /// shows too, where it ends below where the next one starts.
    pub(crate) fn y_on(&self, x: f64, y: f64, top: f64) -> f64 {
        let top = if top.is_nan() {
            if y >= self.below && y < self.keep {
                return y;
            }
            y
        } else {
            top
        };
        if top >= self.cut && top < self.below {
            return (y + self.by).max(self.next);
        }
        if y > top && top < self.below { self.y_above(x, y) } else { self.y(x, y) }
    }

    /// `rect` moved, its column (if any) found by its centre.
    pub(crate) fn rect(&self, rect: Rect) -> Rect {
        let x = rect.center().x;
        Rect::new(rect.x0, self.y(x, rect.y0), rect.x1, self.y(x, rect.y1))
    }

    /// `b` moved, its column (if any) found by `x`.
    fn moved(&self, b: &Break, x: f64) -> Break {
        Break {
            end: self.y(x, b.end),
            start: self.y(x, b.start),
            span_to: self.y(x, b.span_to),
            header: b.header.map(|r| self.rect(r)),
            footer: b.footer.map(|r| self.rect(r)),
            ..b.clone()
        }
    }
}

/// One page: the stitched canvas from `from` to `end` below the repeated `header`, its content ending at `to`, where
/// the repeated `footer` goes.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Page {
    pub(crate) from: f64,
    pub(crate) to: f64,
    pub(crate) end: f64,
    pub(crate) header: Option<Rect>,
    pub(crate) footer: Option<Rect>,
}

/// A break a page may end at: one of the canvas's, or one inside a row.
enum Cut {
    Break(usize),
    Row(usize, Shift),
}

/// The pages of a canvas from `from` to `length` px, page `i` (from 0) showing `height(i)` px of it, broken at `breaks`
/// (in any order) or inside `rows`, and the shifts that stitch the canvas the pages cut, in order; past `MAX_PAGES`, the
/// first `MAX_PAGES + 1` pages only. The pages are in stitched px.
pub(crate) fn paginate(breaks: &[Break], rows: &[Row], (from, length): (f64, f64), height: impl Fn(usize) -> f64) -> (Vec<Page>, Vec<Shift>) {
    let mut breaks = breaks.to_vec();
    breaks.sort_by(|a, b| a.end.total_cmp(&b.end));
    let mut rows = rows.to_vec();
    let mut length = length;
    let mut pages: Vec<Page> = Vec::new();
    let mut shifts: Vec<Shift> = Vec::new();
    // How many shifts there were when each page was cut: a footer below it moves with the later ones.
    let mut made: Vec<usize> = Vec::new();
    let mut top = from;
    let mut header: Option<Rect> = None;
    while pages.len() <= MAX_PAGES {
        let limit = top + height(pages.len()) - header.map_or(0.0, |h| h.height());
        let mut chosen: Option<(u32, f64, Cut)> = None;
        // The first forced break on the page, past its start (none at the very top of a page: no empty page).
        for (i, b) in breaks.iter().enumerate() {
            if b.forced && b.end > top && b.start > top && b.end <= limit + FIT_EPSILON {
                chosen = Some((0, b.end, Cut::Break(i)));
                break;
            }
        }
        if chosen.is_none() && length <= limit + FIT_EPSILON {
            pages.push(Page {
                from: top,
                to: length,
                end: limit,
                header,
                footer: None,
            });
            made.push(shifts.len());
            break;
        }
        // Else the break that goes against the fewest rules, the latest of those.
        if chosen.is_none() {
            for (i, b) in breaks.iter().enumerate() {
                let room = limit - b.footer.map_or(0.0, |f| f.height()) - b.inset.1;
                let end = if b.span_to > b.end { b.span_to.min(room) } else { b.end };
                let start = if b.span_to > b.end { end } else { b.start };
                if end < b.end || end <= top || start <= top || end > room + FIT_EPSILON {
                    continue;
                }
                if chosen
                    .as_ref()
                    .is_none_or(|(avoid, at, _)| b.avoid < *avoid || (b.avoid == *avoid && end >= *at))
                {
                    chosen = Some((b.avoid, end, Cut::Break(i)));
                }
            }
            for (i, row) in rows.iter().enumerate() {
                let Some((avoid, end, shift)) = split(row, top, limit) else { continue };
                if chosen.as_ref().is_none_or(|(a, at, _)| avoid < *a || (avoid == *a && end >= *at)) {
                    chosen = Some((avoid, end, Cut::Row(i, shift)));
                }
            }
        }
        made.push(shifts.len());
        let mut split_row = None;
        let (end, footer, next, shift) = match chosen {
            Some((_, end, Cut::Break(i))) => {
                let Some(b) = breaks.get(i) else { break };
                let start = if b.span_to > b.end { end } else { b.start };
                // What follows the break starts at the top of the next page, below any clone box's top border and padding.
                let shift = Shift {
                    top,
                    below: start,
                    keep: start.max(end),
                    cut: end,
                    next: limit,
                    by: limit - start + b.inset.0,
                    columns: Vec::new(),
                };
                (end, b.footer, b.header, shift)
            }
            Some((_, end, Cut::Row(i, shift))) => {
                let Some(row) = rows.get(i) else { break };
                split_row = Some(i);
                (end, row.footer, row.header, shift)
            }
            // Nothing fits: the box at the end of the page is taller than it and cannot break, so it is cut there.
            None => (
                limit,
                None,
                None,
                Shift {
                    top,
                    below: limit,
                    keep: limit,
                    cut: limit,
                    next: limit,
                    by: 0.0,
                    columns: Vec::new(),
                },
            ),
        };
        pages.push(Page {
            from: top,
            to: end,
            end: limit,
            header,
            footer,
        });
        top = limit;
        header = next;
        if shift.by == 0.0 && shift.columns.is_empty() {
            continue;
        }
        header = header.map(|r| shift.rect(r));
        length = shift.y(f64::NAN, length);
        for b in &mut breaks {
            *b = shift.moved(b, f64::NAN);
        }
        for row in &mut rows {
            row.top = shift.y(f64::NAN, row.top);
            row.bottom = shift.y(f64::NAN, row.bottom);
            row.footer = row.footer.map(|r| shift.rect(r));
            row.header = row.header.map(|r| shift.rect(r));
            for c in &mut row.columns {
                let x = (c.x0 + c.x1) / 2.0;
                c.top = shift.y(x, c.top);
                c.end = shift.y(x, c.end);
                for b in &mut c.breaks {
                    *b = shift.moved(b, x);
                }
            }
        }
        // The rest of a row broken inside starts at the top of the next page.
        if let Some(row) = split_row.and_then(|i| rows.get_mut(i)) {
            row.top = limit;
        }
        shifts.push(shift);
    }
    // A page's footer, from the canvas below it, moves with the shifts made after the page.
    for (page, &k) in pages.iter_mut().zip(&made) {
        for shift in shifts.get(k..).unwrap_or_default() {
            page.footer = page.footer.map(|r| shift.rect(r));
        }
    }
    (pages, shifts)
}

/// The break inside `row` on the page from `top` to `limit`, if the row crosses the page's end and one of its columns
/// shows some of its content above it: what it goes against, where the page ends, and how it moves the canvas. Each
/// column breaks at the break inside it that goes against the fewest rules, the latest of those; else before its
/// content (pushing it whole); else, a column taller than the page that cannot break, where the page ends.
// shortcut: a forced break inside a box of a row is taken as an unforced one, and a cell's middle or bottom aligned
// content keeps its offset; honour them if documents need it.
fn split(row: &Row, top: f64, limit: f64) -> Option<(u32, f64, Shift)> {
    let room = limit - row.footer.map_or(0.0, |f| f.height()) - row.inset.1;
    if !(row.top < room - FIT_EPSILON && row.bottom > room + FIT_EPSILON) {
        return None;
    }
    let mut avoid = 0;
    let mut progress = false;
    // Where the row's last box ends once moved.
    let mut bottom = f64::NEG_INFINITY;
    let mut columns = Vec::new();
    for c in &row.columns {
        if c.end <= room + FIT_EPSILON {
            progress |= c.end > c.top + FIT_EPSILON && c.end > top + FIT_EPSILON;
            columns.push(ColumnShift {
                x0: c.x0,
                x1: c.x1,
                from: c.end.max(top),
                end: c.end,
                stretched: c.stretched,
                by: 0.0,
            });
            continue;
        }
        // (what it goes against, where the column's content ends on this page, where it starts on the next, the inset)
        let mut pick: Option<(u32, f64, f64, f64)> = None;
        if c.top > top + FIT_EPSILON && c.top < limit {
            pick = Some((c.avoid, c.top, c.top, 0.0));
        }
        for b in &c.breaks {
            let r = room - b.inset.1;
            let end = if b.span_to > b.end { b.span_to.min(r) } else { b.end };
            let start = if b.span_to > b.end { end } else { b.start };
            if end < b.end || end <= top || start <= top || end > r + FIT_EPSILON {
                continue;
            }
            if pick.is_none_or(|(a, at, ..)| b.avoid < a || (b.avoid == a && end >= at)) {
                pick = Some((b.avoid, end, start, b.inset.0));
            }
        }
        let (a, end, start, inset) = pick.unwrap_or((0, room, room, 0.0));
        progress |= end > c.top + FIT_EPSILON;
        avoid = avoid.max(a);
        let by = limit - start + inset + row.inset.0;
        bottom = bottom.max(c.end + by + c.below);
        columns.push(ColumnShift {
            x0: c.x0,
            x1: c.x1,
            from: start,
            end: c.end,
            stretched: c.stretched,
            by,
        });
    }
    if !progress {
        return None;
    }
    // What follows the row moves as far as the row's longest column grows, at least past the room left on the page.
    let by = (bottom - row.bottom).max(limit - room + row.inset.0);
    Some((
        row.avoid + avoid,
        room,
        Shift {
            top,
            below: row.bottom,
            keep: row.bottom,
            cut: row.bottom,
            next: limit,
            by,
            columns,
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::{Break, Column, MAX_PAGES, Page, Row, Shift, paginate};
    use kurbo::Rect;

    fn run(breaks: &[Break], length: f64, height: impl Fn(usize) -> f64) -> Vec<Page> {
        paginate(breaks, &[], (0.0, length), height).0
    }

    /// Each page's content, as the canvas px it shows from and to (the stitched px less the page's top).
    fn spans(pages: &[Page]) -> Vec<(f64, f64)> {
        pages.iter().map(|p| (p.from, p.to)).collect()
    }

    #[test]
    fn breaks_as_late_as_it_can_and_skips_margins() {
        // Blocks 0-80, 100-180 and 200-280 with 20 px margins between them, on 150 px pages: each page starts where
        // the one before ends, the next block at its top.
        let breaks = [Break::at(80.0, 100.0), Break::at(180.0, 200.0)];
        assert_eq!(spans(&run(&breaks, 280.0, |_| 150.0)), [(0.0, 80.0), (150.0, 230.0), (300.0, 380.0)]);
        assert_eq!(spans(&run(&breaks, 280.0, |_| 200.0)), [(0.0, 180.0), (200.0, 280.0)]);
        assert_eq!(spans(&run(&[], 0.0, |_| 200.0)), [(0.0, 0.0)]);
    }

    #[test]
    fn prefers_breaks_nothing_avoids_and_relaxes_when_there_is_none() {
        let avoided = Break {
            avoid: 1,
            ..Break::at(140.0, 140.0)
        };
        assert_eq!(
            spans(&run(&[Break::at(40.0, 40.0), avoided.clone()], 200.0, |_| 150.0)),
            [(0.0, 40.0), (150.0, 250.0), (300.0, 360.0)]
        );
        assert_eq!(spans(&run(&[avoided], 200.0, |_| 150.0)), [(0.0, 140.0), (150.0, 210.0)]);
    }

    #[test]
    fn cuts_a_box_taller_than_the_page_where_the_page_ends() {
        assert_eq!(
            spans(&run(&[Break::at(10.0, 10.0)], 330.0, |_| 100.0)),
            [(0.0, 10.0), (100.0, 200.0), (200.0, 300.0), (300.0, 400.0), (400.0, 420.0)]
        );
        // The empty end of a tall box breaks anywhere.
        let tail = Break {
            span_to: 300.0,
            ..Break::at(20.0, 20.0)
        };
        assert_eq!(
            spans(&run(&[Break::at(10.0, 10.0), tail], 300.0, |_| 100.0)),
            [(0.0, 100.0), (100.0, 200.0), (200.0, 300.0)]
        );
    }

    #[test]
    fn gives_each_page_its_own_height() {
        // A first page 50 px tall (`@page :first { margin-top }`), then 100 px ones.
        let breaks: Vec<Break> = (1..10).map(|i| Break::at(f64::from(i) * 25.0, f64::from(i) * 25.0)).collect();
        let pages = run(&breaks, 250.0, |i| if i == 0 { 50.0 } else { 100.0 });
        assert_eq!(spans(&pages), [(0.0, 50.0), (50.0, 150.0), (150.0, 250.0)]);
        assert_eq!(pages.iter().map(|p| p.end).collect::<Vec<_>>(), [50.0, 150.0, 250.0]);
    }

    #[test]
    fn stops_past_the_page_limit() {
        assert_eq!(run(&[], 1e12, |_| 1.0).len(), MAX_PAGES + 1);
    }

    #[test]
    fn takes_the_first_forced_break_and_never_starts_with_an_empty_page() {
        let forced = |end: f64| Break {
            forced: true,
            ..Break::at(end, end + 5.0)
        };
        assert_eq!(
            spans(&run(&[forced(0.0), forced(30.0), forced(60.0)], 100.0, |_| 500.0)),
            [(0.0, 30.0), (500.0, 525.0), (1000.0, 1035.0)]
        );
    }

    #[test]
    fn repeats_table_headers_and_footers_in_the_room_they_leave() {
        // A 20 px header, rows of 50 px from 20 to 220, a 10 px footer from 220 to 230, on 100 px pages.
        let header = Rect::new(0.0, 0.0, 100.0, 20.0);
        let footer = Rect::new(0.0, 220.0, 100.0, 230.0);
        let row = |end: f64| Break {
            header: Some(header),
            footer: Some(footer),
            ..Break::at(end, end)
        };
        let pages = run(&[row(70.0), row(120.0), row(170.0)], 230.0, |_| 100.0);
        // Each page after the first is 80 px below its header: rows 70-120 and 120-170 show from 100 and 180.
        assert_eq!(spans(&pages), [(0.0, 70.0), (100.0, 150.0), (180.0, 230.0), (260.0, 320.0)]);
        // The footer moves down with the rows above it: each page repeats it from where it ends up.
        let moved = Some(Rect::new(0.0, 310.0, 100.0, 320.0));
        assert_eq!((pages[0].header, pages[0].footer), (None, moved));
        assert_eq!((pages[1].header, pages[1].footer), (Some(header), moved));
        assert_eq!((pages[3].header, pages[3].footer), (Some(header), None));
    }

    #[test]
    fn moves_the_content_after_a_clone_box_break_below_its_border_and_padding() {
        // Lines of 20 px inside a box with 10 px of border and padding above and below its content.
        let breaks: Vec<Break> = (1..6)
            .map(|i| Break {
                inset: (10.0, 10.0),
                ..Break::at(f64::from(i) * 20.0, f64::from(i) * 20.0)
            })
            .collect();
        let (pages, shifts) = paginate(&breaks, &[], (0.0, 130.0), |_| 75.0);
        // 75 px pages: the content ends 10 px above each page's end and starts 10 px below the next one's top.
        assert_eq!(spans(&pages), [(0.0, 60.0), (75.0, 125.0), (150.0, 190.0)]);
        let expected = Shift {
            top: 0.0,
            below: 60.0,
            keep: 60.0,
            cut: 60.0,
            next: 75.0,
            by: 25.0,
            columns: Vec::new(),
        };
        assert_eq!(shifts[0], expected);
    }

    /// A column from `x0` to `x1` whose lines of 20 px run from `top` to `end`, each line a break.
    fn column(x0: f64, x1: f64, top: f64, end: f64) -> Column {
        let mut breaks = Vec::new();
        let mut at = top + 20.0;
        while at < end {
            breaks.push(Break::at(at, at));
            at += 20.0;
        }
        Column {
            x0,
            x1,
            top,
            end,
            below: 0.0,
            stretched: true,
            avoid: 0,
            breaks,
        }
    }

    #[test]
    fn breaks_each_box_of_a_row_at_its_own_line_and_moves_what_follows() {
        // A row from 50 to 250 of two boxes, lines from 50 (to 250 and to 130), on 100 px pages; a block after it.
        let row = Row {
            top: 50.0,
            bottom: 250.0,
            avoid: 0,
            inset: (0.0, 0.0),
            header: None,
            footer: None,
            columns: vec![column(0.0, 100.0, 50.0, 250.0), column(110.0, 200.0, 50.0, 130.0)],
        };
        let breaks = [Break::at(50.0, 50.0), Break::at(250.0, 250.0)];
        let (pages, shifts) = paginate(&breaks, &[row], (0.0, 300.0), |_| 95.0);
        // Both boxes break after their second line (90): the second box's 40 px stay on the second page, the first's
        // 160 px fill it and the next.
        assert_eq!(spans(&pages)[0], (0.0, 95.0));
        let first = &shifts[0];
        assert_eq!((first.below, first.by), (250.0, 5.0));
        assert_eq!((first.columns[0].from, first.columns[0].by, first.columns[1].from), (90.0, 5.0, 90.0));
        // The first box's content at 90 moves to the next page's top; the second's last line too.
        assert_eq!((first.y(50.0, 90.0), first.y(150.0, 110.0), first.y(f64::NAN, 260.0)), (95.0, 115.0, 265.0));
        assert_eq!(pages.len(), 4, "{pages:?}");
    }

    #[test]
    fn pushes_a_row_whose_box_avoids_breaking_inside_and_never_splits_without_progress() {
        let mut avoiding = column(0.0, 100.0, 60.0, 180.0);
        avoiding.avoid = 1;
        for b in &mut avoiding.breaks {
            b.avoid = 1;
        }
        let row = |columns: Vec<Column>| Row {
            top: 60.0,
            bottom: 180.0,
            avoid: 0,
            inset: (0.0, 0.0),
            header: None,
            footer: None,
            columns,
        };
        let breaks = [Break::at(60.0, 60.0), Break::at(180.0, 180.0)];
        let (pages, _) = paginate(&breaks, &[row(vec![avoiding, column(110.0, 200.0, 60.0, 100.0)])], (0.0, 180.0), |_| 150.0);
        assert_eq!(spans(&pages), [(0.0, 60.0), (150.0, 270.0)]);
        // One line a box, crossing the page's end: the row moves whole, as no box can show a line on the page.
        let one = |x0: f64| Column {
            breaks: Vec::new(),
            ..column(x0, x0 + 90.0, 140.0, 160.0)
        };
        let row = Row {
            top: 140.0,
            bottom: 160.0,
            ..row(vec![one(0.0), one(100.0)])
        };
        let (pages, _) = paginate(&[Break::at(140.0, 140.0)], &[row], (0.0, 160.0), |_| 150.0);
        assert_eq!(spans(&pages), [(0.0, 140.0), (150.0, 170.0)]);
    }
}
