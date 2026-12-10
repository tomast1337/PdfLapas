//! Splits a document laid out as one continuous canvas into pages (CSS Fragmentation 3): at the break the most rules
//! allow, as late on each page as it can, as Chromium does. Pure data: `paged` collects the breaks from Blitz.

use kurbo::Rect;

use crate::color::Rgba;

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
    /// The background colours of the boxes the break falls inside, outermost first, each over its box's horizontal
    /// extent: a box broken there fills the rest of the page (CSS Fragmentation 3 §4.4).
    pub(crate) stretch: Vec<(f64, f64, Rgba)>,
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
            stretch: Vec::new(),
        }
    }
}

/// One page: the canvas from `from` to `to` below the repeated `header` and above the repeated `footer`, and the
/// backgrounds stretched from `to` to the end of the page.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Page {
    pub(crate) from: f64,
    pub(crate) to: f64,
    pub(crate) header: Option<Rect>,
    pub(crate) footer: Option<Rect>,
    pub(crate) stretch: Vec<(f64, f64, Rgba)>,
}

/// The pages of a canvas `length` px long, page `i` (from 0) showing `height(i)` px of it, broken at `breaks` (in any
/// order); past `MAX_PAGES`, the first `MAX_PAGES + 1` only.
pub(crate) fn paginate(breaks: &[Break], length: f64, height: impl Fn(usize) -> f64) -> Vec<Page> {
    let mut order: Vec<&Break> = breaks.iter().collect();
    order.sort_by(|a, b| a.end.total_cmp(&b.end));
    let mut pages = Vec::new();
    let mut top = 0.0;
    let mut header: Option<Rect> = None;
    loop {
        if pages.len() > MAX_PAGES {
            return pages;
        }
        let limit = top + height(pages.len()) - header.map_or(0.0, |h| h.height());
        let mut chosen: Option<(f64, &Break)> = None;
        // The first forced break on the page, past its start (none at the very top of a page: no empty page).
        for b in &order {
            if b.forced && b.end > top && b.start > top && b.end <= limit + FIT_EPSILON {
                chosen = Some((b.end, b));
                break;
            }
        }
        if chosen.is_none() && length <= limit + FIT_EPSILON {
            pages.push(Page {
                from: top,
                to: length,
                header,
                footer: None,
                stretch: Vec::new(),
            });
            return pages;
        }
        // Else the break that goes against the fewest rules, the latest of those.
        if chosen.is_none() {
            for b in &order {
                let room = limit - b.footer.map_or(0.0, |f| f.height());
                let end = if b.span_to > b.end { b.span_to.min(room) } else { b.end };
                let start = if b.span_to > b.end { end } else { b.start };
                if end < b.end || end <= top || start <= top || end > room + FIT_EPSILON {
                    continue;
                }
                let better = match chosen {
                    None => true,
                    Some((at, best)) => b.avoid < best.avoid || (b.avoid == best.avoid && end >= at),
                };
                if better {
                    chosen = Some((end, b));
                }
            }
        }
        match chosen {
            Some((end, b)) => {
                let start = if b.span_to > b.end { end } else { b.start };
                pages.push(Page {
                    from: top,
                    to: end,
                    header,
                    footer: b.footer,
                    stretch: b.stretch.clone(),
                });
                top = start;
                header = b.header;
            }
            // Nothing fits: the box at the end of the page is taller than it and cannot break, so it is cut there.
            None => {
                pages.push(Page {
                    from: top,
                    to: limit,
                    header,
                    footer: None,
                    stretch: Vec::new(),
                });
                top = limit;
                header = None;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Break, MAX_PAGES, Page, paginate};
    use crate::color::Rgba;
    use kurbo::Rect;

    fn spans(pages: &[Page]) -> Vec<(f64, f64)> {
        pages.iter().map(|p| (p.from, p.to)).collect()
    }

    #[test]
    fn breaks_as_late_as_it_can_and_skips_margins() {
        // Blocks 0-80, 100-180 and 200-280 with 20 px margins between them, on 150 px pages.
        let breaks = [Break::at(80.0, 100.0), Break::at(180.0, 200.0)];
        assert_eq!(spans(&paginate(&breaks, 280.0, |_| 150.0)), [(0.0, 80.0), (100.0, 180.0), (200.0, 280.0)]);
        assert_eq!(spans(&paginate(&breaks, 280.0, |_| 200.0)), [(0.0, 180.0), (200.0, 280.0)]);
        assert_eq!(spans(&paginate(&[], 0.0, |_| 200.0)), [(0.0, 0.0)]);
    }

    #[test]
    fn prefers_breaks_nothing_avoids_and_relaxes_when_there_is_none() {
        let avoided = Break {
            avoid: 1,
            ..Break::at(140.0, 140.0)
        };
        assert_eq!(
            spans(&paginate(&[Break::at(40.0, 40.0), avoided.clone()], 200.0, |_| 150.0)),
            [(0.0, 40.0), (40.0, 140.0), (140.0, 200.0)]
        );
        assert_eq!(spans(&paginate(&[avoided], 200.0, |_| 150.0)), [(0.0, 140.0), (140.0, 200.0)]);
    }

    #[test]
    fn cuts_a_box_taller_than_the_page_where_the_page_ends() {
        assert_eq!(
            spans(&paginate(&[Break::at(10.0, 10.0)], 330.0, |_| 100.0)),
            [(0.0, 10.0), (10.0, 110.0), (110.0, 210.0), (210.0, 310.0), (310.0, 330.0)]
        );
        // The empty end of a tall box breaks anywhere.
        let tail = Break {
            span_to: 300.0,
            ..Break::at(20.0, 20.0)
        };
        assert_eq!(
            spans(&paginate(&[Break::at(10.0, 10.0), tail], 300.0, |_| 100.0)),
            [(0.0, 100.0), (100.0, 200.0), (200.0, 300.0)]
        );
    }

    #[test]
    fn gives_each_page_its_own_height() {
        // A first page 50 px tall (`@page :first { margin-top }`), then 100 px ones.
        let breaks: Vec<Break> = (1..10).map(|i| Break::at(f64::from(i) * 25.0, f64::from(i) * 25.0)).collect();
        let pages = paginate(&breaks, 250.0, |i| if i == 0 { 50.0 } else { 100.0 });
        assert_eq!(spans(&pages), [(0.0, 50.0), (50.0, 150.0), (150.0, 250.0)]);
    }

    #[test]
    fn stops_past_the_page_limit() {
        assert_eq!(paginate(&[], 1e12, |_| 1.0).len(), MAX_PAGES + 1);
    }

    #[test]
    fn takes_the_first_forced_break_and_never_starts_with_an_empty_page() {
        let forced = |end: f64| Break {
            forced: true,
            ..Break::at(end, end + 5.0)
        };
        assert_eq!(
            spans(&paginate(&[forced(0.0), forced(30.0), forced(60.0)], 100.0, |_| 500.0)),
            [(0.0, 30.0), (35.0, 60.0), (65.0, 100.0)]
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
        let pages = paginate(&[row(70.0), row(120.0), row(170.0)], 230.0, |_| 100.0);
        assert_eq!(spans(&pages), [(0.0, 70.0), (70.0, 120.0), (120.0, 170.0), (170.0, 230.0)]);
        assert_eq!((pages[0].header, pages[0].footer), (None, Some(footer)));
        assert_eq!((pages[1].header, pages[3].header, pages[3].footer), (Some(header), Some(header), None));
        let stretched = Break {
            stretch: vec![(0.0, 50.0, Rgba(1, 2, 3, 1.0))],
            ..Break::at(70.0, 80.0)
        };
        assert_eq!(paginate(&[stretched], 150.0, |_| 100.0)[0].stretch.len(), 1);
    }
}
