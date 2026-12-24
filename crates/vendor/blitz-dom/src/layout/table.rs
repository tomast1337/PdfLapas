use blitz_traits::node_id::NodeId;
use std::{ops::Range, sync::Arc};
use style::color::AbsoluteColor;
use style::logical_geometry::WritingMode;
use style::properties::ComputedValues;
use stylo_taffy::CopyStyleGetters;

use atomic_refcell::AtomicRefCell;
use markup5ever::local_name;
use style::properties::style_structs::Border;
use style::servo_arc::Arc as ServoArc;
use style::typed_om::NumericBaseType;
use style::values::computed::calc::CalcPercentageLeaf;
use style::values::computed::length_percentage::{
    CalcLengthPercentage, CalcNode, ComputedLeaf, Unpacked as UnpackedLengthPercentage,
};
use style::values::computed::{Length, LengthPercentage};
use style::values::generics::Optional;
use style::values::specified::box_::{DisplayInside, DisplayOutside};
use style::{
    Atom, computed_values::border_collapse::T as BorderCollapse,
    computed_values::table_layout::T as TableLayout, values::computed::BorderStyle,
};
use style_traits::values::specified::AllowedNumericType;
use taffy::{
    CalcHandle, DetailedGridInfo, LayoutPartialTree as _, MaybeResolve as _, ResolveOrZero,
    TrackSizingFunction, style_helpers,
};

use crate::BaseDocument;
use crate::layout::LayoutPassState;

use super::damage::{CONSTRUCT_BOX, CONSTRUCT_DESCENDENT, CONSTRUCT_FC};
use super::resolve_calc_value;

pub struct TableTreeWrapper<'a, 'doc> {
    pub(crate) doc: &'a mut LayoutPassState<'doc>,
    pub(crate) ctx: Arc<TableContext>,
    /// The table's style with the column widths of the auto table layout algorithm
    pub(crate) style: Option<taffy::Style<Atom>>,
}

// Deliberately not `Clone`: `style` may hold raw pointers into `calc_values`.
#[derive(Debug)]
pub struct TableContext {
    pub style: taffy::Style<Atom>,
    pub cells: Vec<TableCell>,
    /// Absolutely positioned descendants of the table's row groups and rows (and of the
    /// table itself). They take no part in the table grid.
    pub oof_children: Vec<(NodeId, taffy::Position)>,
    pub rows: Vec<TableRow>,
    pub columns: Vec<TableColumn>,
    pub computed_grid_info: AtomicRefCell<Option<DetailedGridInfo<Atom>>>,
    pub border_style: Option<ServoArc<Border>>,
    pub border_collapse: BorderCollapse,
    /// Whether the table uses the fixed table layout algorithm
    pub is_fixed: bool,
    /// The resolved borders of the collapsed borders model (`None` in the separated one)
    pub collapsed_borders: Option<CollapsedBorders>,
    /// Backing storage for `calc()` track sizes synthesised by the table layout code.
    /// Taffy stores calc values as raw pointers, so these must outlive the `style`.
    #[allow(dead_code)]
    calc_values: Vec<LengthPercentage>,
}

// #[derive(Debug, Clone, Eq, PartialEq)]
// pub enum TableItemKind {
//     Row,
//     Cell,
// }

#[derive(Debug, Clone)]
pub struct TableCell {
    // kind: TableItemKind,
    pub node_id: NodeId,
    /// Index (into `TableContext::rows`) of the row the cell originates in
    pub row: u16,
    /// Index of the column the cell originates in
    pub column: u16,
    /// The number of columns the cell spans
    pub colspan: u16,
    /// The number of rows the cell spans
    pub rowspan: u16,
    style: taffy::Style<Atom>,
}

/// One edge of the collapsed borders grid, after border conflict resolution (CSS 2.1 §17.6.2.1)
#[derive(Debug, Clone, Copy)]
pub struct CollapsedEdge {
    /// 0 when the edge has no border (every candidate `none`, one `hidden`, or inside a spanning cell)
    pub width: f32,
    pub style: BorderStyle,
    pub color: AbsoluteColor,
}

impl CollapsedEdge {
    const NONE: Self = Self {
        width: 0.0,
        style: BorderStyle::None,
        color: AbsoluteColor::TRANSPARENT_BLACK,
    };
}

/// The collapsed borders of a table: the edge above each grid slot and left of each grid slot
#[derive(Debug, Clone, Default)]
pub struct CollapsedBorders {
    pub rows: usize,
    pub columns: usize,
    /// `(rows + 1) * columns` edges: the one above row `r` at column `c` is `[r * columns + c]`
    pub horizontal: Vec<CollapsedEdge>,
    /// `rows * (columns + 1)` edges: the one left of column `c` in row `r` is `[r * (columns + 1) + c]`
    pub vertical: Vec<CollapsedEdge>,
}

/// Tracks the current column position while walking the table's cells, so that
/// cells are assigned the same columns Taffy's dense auto-placement will give them
/// (skipping columns still occupied by rowspan cells from earlier rows).
#[derive(Debug, Default)]
struct ColumnCursor {
    /// The column the next cell in the current row will be placed in
    col: u16,
    /// The total number of columns seen so far
    num_columns: u16,
    /// For each column, the number of rows it is occupied by a rowspan cell, the current one
    /// included until the next row starts
    rowspans: Vec<u16>,
}

impl ColumnCursor {
    fn start_row(&mut self) {
        self.col = 0;
        for remaining in self.rowspans.iter_mut() {
            *remaining = remaining.saturating_sub(1);
        }
    }

    /// Advance past occupied columns, returning the column of the next cell
    fn next_free(&mut self) -> u16 {
        while self.rowspans.get(self.col as usize).is_some_and(|r| *r > 0) {
            self.col += 1;
        }
        self.col
    }

    fn place(&mut self, colspan: u16, rowspan: u16) {
        let end = self.col + colspan;
        if self.rowspans.len() < end as usize {
            self.rowspans.resize(end as usize, 0);
        }
        for remaining in &mut self.rowspans[self.col as usize..end as usize] {
            *remaining = rowspan;
        }
        self.col = end;
        self.num_columns = self.num_columns.max(end);
    }
}

#[derive(Debug, Clone)]
pub struct TableColumn {
    pub node_id: NodeId,
    /// The column group (if any) that contains the column
    pub group: Option<NodeId>,
}

#[derive(Debug, Clone)]
pub struct TableRow {
    // kind: TableItemKind,
    pub node_id: NodeId,
    /// The row group (if any) that contains the row
    pub group: Option<NodeId>,
    /// The row's specified `height`, if it is a length
    pub height: Option<f32>,
    /// Whether the row or any cell originating in it (and spanning only this row) has a
    /// specified length `height`. Such rows do not receive excess table height when there
    /// are unconstrained rows to receive it instead.
    pub is_constrained: bool,
}

/// The used width of one border side: border widths are not adjusted for
/// border-style in computed styles, so a border with `none`/`hidden` style
/// must be treated as zero-width.
/// The writing mode the table's grid runs in (the table's own)
#[cfg_attr(not(feature = "writing-mode"), allow(unused_variables))]
fn table_wm(doc: &BaseDocument, table_root_node_id: NodeId) -> WritingMode {
    #[cfg(feature = "writing-mode")]
    {
        if doc.try_root_element().map(|root| root.id) == Some(table_root_node_id) {
            doc.root_layout_wm(table_root_node_id)
        } else {
            doc.nodes[table_root_node_id].writing_mode()
        }
    }
    #[cfg(not(feature = "writing-mode"))]
    {
        WritingMode::empty()
    }
}

/// Convert a table part's style into the table's writing mode
fn table_taffy_style(style: &ComputedValues, table_wm: WritingMode) -> taffy::Style<Atom> {
    stylo_taffy::to_taffy_style_in(style, table_wm)
}

fn side_width(width: app_units::Au, style: BorderStyle) -> f32 {
    if style.none_or_hidden() {
        0.0
    } else {
        width.to_f32_px()
    }
}

/// Build a `calc(<percent> + <length>)` track sizing function. The calc value is
/// boxed and stored in `calc_values` so that the raw pointer Taffy holds stays valid.
fn percent_plus_length(
    calc_values: &mut Vec<LengthPercentage>,
    percent: f32,
    length: f32,
) -> TrackSizingFunction {
    let node = CalcNode::Sum(
        vec![
            CalcNode::Leaf(ComputedLeaf::Percentage(CalcPercentageLeaf::new(
                percent,
                Optional::Some(NumericBaseType::Length),
            ))),
            CalcNode::Leaf(ComputedLeaf::Length(Length::new(length))),
        ]
        .into(),
    );
    let value = LengthPercentage::new_calc(node, AllowedNumericType::NonNegative);
    let dim = match value.unpack() {
        UnpackedLengthPercentage::Calc(calc) => {
            let ptr = calc as *const CalcLengthPercentage as *const ();
            // SAFETY: the pointer targets the heap allocation owned by `value`, which
            // is kept alive by `calc_values` for as long as the TableContext exists.
            unsafe {
                taffy::Dimension::from_raw(taffy::CompactLength::calc(CalcHandle::from_ptr(ptr)))
            }
        }
        UnpackedLengthPercentage::Length(len) => style_helpers::length(len.px()),
        UnpackedLengthPercentage::Percentage(p) => style_helpers::percent(p.0),
    };
    calc_values.push(value);
    dim.into()
}

pub(crate) fn build_table_context(
    doc: &mut BaseDocument,
    table_root_node_id: NodeId,
) -> (TableContext, Vec<NodeId>) {
    let mut cells: Vec<TableCell> = Vec::new();
    let mut oof_children: Vec<(NodeId, taffy::Position)> = Vec::new();
    let mut rows: Vec<TableRow> = Vec::new();
    let mut row = 0u16;
    let mut cursor = ColumnCursor::default();

    let wm = table_wm(doc, table_root_node_id);
    let root_node = &mut doc.nodes[table_root_node_id];

    let children = std::mem::take(&mut root_node.children);

    let Some(stylo_styles) = root_node.primary_styles() else {
        panic!("Ignoring table because it has no styles");
    };

    let mut style = table_taffy_style(&stylo_styles, wm);
    style.item_is_table = true;
    // Use `dense` row-flow so that each cell scans the row from its
    // leftmost column for the first free track. Without `dense`,
    // `place_definite_secondary_axis_item` keeps a per-item secondary
    // cursor across rows, which means cells in later rows do not
    // backfill columns freed up by rowspan cells from earlier rows.
    style.grid_auto_flow = taffy::GridAutoFlow::RowDense;
    style.grid_auto_columns = Vec::new();
    style.grid_auto_rows = Vec::new();

    // The fixed table layout algorithm only applies when the table has a non-auto width
    let is_fixed = match stylo_styles.clone_table_layout() {
        TableLayout::Fixed => !style.size.width.is_auto(),
        TableLayout::Auto => false,
    };

    let border_collapse = stylo_styles.clone_border_collapse();
    let border_spacing = stylo_styles.clone_border_spacing().0;

    drop(stylo_styles);

    let mut columns: Vec<TableColumn> = Vec::new();
    let mut column_sizes: Vec<taffy::TrackSizingFunction> = Vec::new();
    for child_id in children.iter().copied() {
        collect_columns(doc, child_id, wm, &mut columns, &mut column_sizes);
    }
    // Percentage column widths only take effect in the fixed table layout algorithm
    if !is_fixed {
        for column in column_sizes.iter_mut() {
            if column.max.into_raw().tag() == taffy::CompactLength::PERCENT_TAG {
                *column = style_helpers::auto();
            }
        }
    }
    let mut first_cell_border: Option<ServoArc<Border>> = None;
    // Percentage widths set on first-row cells: (column index, percentage, padding + border)
    let mut percent_columns: Vec<(u16, f32, f32)> = Vec::new();
    let mut calc_values: Vec<LengthPercentage> = Vec::new();
    // Header row groups are laid out before other rows, and footer row groups after
    let row_group_order = |doc: &BaseDocument, child_id: NodeId| -> u8 {
        let display = doc.nodes[child_id]
            .primary_styles()
            .map(|s| s.clone_display());
        match display.map(|d| d.inside()) {
            Some(DisplayInside::TableHeaderGroup) => 0,
            Some(DisplayInside::TableFooterGroup) => 2,
            _ => 1,
        }
    };
    for order in 0..3 {
        for child_id in children.iter().copied() {
            if row_group_order(doc, child_id) != order {
                continue;
            }
            collect_table_cells(
                doc,
                child_id,
                wm,
                is_fixed,
                border_collapse,
                &mut row,
                &mut cursor,
                &mut cells,
                &mut oof_children,
                &mut rows,
                &mut column_sizes,
                &mut first_cell_border,
                &mut percent_columns,
            );
        }
    }
    let remaining_column = if is_fixed {
        style_helpers::minmax(style_helpers::length(0.0), style_helpers::fr(1.0))
    } else {
        style_helpers::auto()
    };
    // Trailing `<col>` columns which contain no cells and have no definite width
    // (i.e. would be zero-width) are dropped, so they don't add border-spacing.
    while column_sizes.len() > cursor.num_columns as usize
        && column_sizes
            .last()
            .is_some_and(|c| c.min.into_raw().tag() == taffy::CompactLength::AUTO_TAG)
    {
        column_sizes.pop();
        columns.pop();
    }
    let num_columns = cursor.num_columns.max(column_sizes.len() as u16);
    column_sizes.resize(num_columns as usize, remaining_column);
    if is_fixed {
        // In the fixed table layout algorithm, percentage column widths resolve against
        // the table's content width minus the horizontal border-spacing between columns,
        // whereas Taffy resolves percentage tracks against the container's inner width
        // (from which only the outer border-spacing has been removed via padding). Fold
        // the inner border-spacing into the percentage using `calc(N% - N * spacing)`.
        let spacing_x = match border_collapse {
            BorderCollapse::Separate => border_spacing.width.px(),
            BorderCollapse::Collapse => 0.0,
        };
        let inner_spacing = spacing_x * num_columns.saturating_sub(1) as f32;
        let mut percent_track = |percent: f32, extra: f32| -> TrackSizingFunction {
            let extra = extra - percent * inner_spacing;
            if extra == 0.0 {
                style_helpers::percent(percent)
            } else {
                percent_plus_length(&mut calc_values, percent, extra)
            }
        };

        for column in column_sizes.iter_mut() {
            if column.max.is_auto() {
                *column = remaining_column;
            } else if column.max.into_raw().tag() == taffy::CompactLength::PERCENT_TAG {
                *column = percent_track(column.max.into_raw().value(), 0.0);
            }
        }

        // Percentage widths on cells apply to the cell's content box, so the
        // cell's horizontal padding and border must be added to the column width.
        for (col_idx, percent, extra) in percent_columns {
            if let Some(column) = column_sizes.get_mut(col_idx as usize) {
                *column = percent_track(percent, extra);
            }
        }
    }

    style.grid_template_columns = column_sizes.into_iter().map(|dim| dim.into()).collect();
    // A row's `height` is a minimum: the row grows to fit the content of its cells.
    // Excess table height is distributed to unconstrained rows (via the stretching of
    // `auto` tracks) if there are any, and to all rows otherwise. So constrained rows
    // use a `max-content` (rather than `auto`) maximum when there are unconstrained rows.
    let has_unconstrained_rows = rows.iter().any(|row| !row.is_constrained);
    style.grid_template_rows = rows
        .iter()
        .map(|row| {
            let min = match row.height {
                Some(height) => style_helpers::length(height),
                None => style_helpers::auto(),
            };
            let max = if row.is_constrained && has_unconstrained_rows {
                style_helpers::max_content()
            } else {
                style_helpers::auto()
            };
            style_helpers::minmax(min, max)
        })
        .collect();

    style.gap = match border_collapse {
        BorderCollapse::Separate => {
            // In the separated borders model, `border-spacing` also applies between
            // the table border and the outermost cells, in addition to between cells.
            let spacing_x = border_spacing.width.px();
            let spacing_y = border_spacing.height.px();
            let padding = style.padding.resolve_or_zero(None, resolve_calc_value);
            style.padding = taffy::Rect {
                left: style_helpers::length(padding.left + spacing_x),
                right: style_helpers::length(padding.right + spacing_x),
                top: style_helpers::length(padding.top + spacing_y),
                bottom: style_helpers::length(padding.bottom + spacing_y),
            };
            taffy::Size {
                width: style_helpers::length(spacing_x),
                height: style_helpers::length(spacing_y),
            }
        }
        BorderCollapse::Collapse => taffy::Size::ZERO.map(style_helpers::length),
    };

    // In the collapsed borders model each cell's border is half of the resolved borders
    // along each of its sides, the table's half of the widest resolved border along each
    // of its sides, and the table's padding does not apply (as Chromium lays them out)
    let collapsed_borders = (border_collapse == BorderCollapse::Collapse).then(|| {
        let (borders, table_border) = collapse_borders(
            doc,
            table_root_node_id,
            &mut cells,
            &rows,
            &columns,
            num_columns as usize,
        );
        style.border = table_border;
        style.padding = taffy::Rect::ZERO.map(style_helpers::length);
        borders
    });

    let layout_children = cells
        .iter()
        .map(|cell| cell.node_id)
        .chain(oof_children.iter().map(|(node_id, _)| *node_id))
        .collect();
    let root_node = &mut doc.nodes[table_root_node_id];
    root_node.children = children;

    (
        TableContext {
            style,
            cells,
            oof_children,
            rows,
            columns,
            computed_grid_info: AtomicRefCell::new(None),
            border_collapse,
            is_fixed,
            border_style: first_cell_border,
            collapsed_borders,
            calc_values,
        },
        layout_children,
    )
}

/// The border one side of a table part offers to an edge: width (0 for `none`/`hidden`), style, color
fn side_border(
    doc: &BaseDocument,
    node_id: NodeId,
    side: usize,
) -> Option<(f32, BorderStyle, AbsoluteColor)> {
    let styles = doc.nodes[node_id].primary_styles()?;
    let border = styles.get_border();
    let (width, style, color) = match side {
        0 => (
            border.border_top_width.0,
            border.border_top_style,
            &border.border_top_color,
        ),
        1 => (
            border.border_right_width.0,
            border.border_right_style,
            &border.border_right_color,
        ),
        2 => (
            border.border_bottom_width.0,
            border.border_bottom_style,
            &border.border_bottom_color,
        ),
        _ => (
            border.border_left_width.0,
            border.border_left_style,
            &border.border_left_color,
        ),
    };
    Some((
        side_width(width, style),
        style,
        color.resolve_to_absolute(&styles.clone_color()),
    ))
}

/// CSS 2.1 §17.6.2.1: `hidden` suppresses the edge; otherwise the widest border wins, then the
/// higher style (double, solid, dashed, dotted, ridge, outset, groove, inset). `candidates` are
/// in the order that breaks the remaining ties: cell, row, row group, column, column group, table,
/// and the left (top) one of two of a kind first.
fn resolve_edge(candidates: &[(f32, BorderStyle, AbsoluteColor)]) -> CollapsedEdge {
    let rank = |style: BorderStyle| match style {
        BorderStyle::Double => 8,
        BorderStyle::Solid => 7,
        BorderStyle::Dashed => 6,
        BorderStyle::Dotted => 5,
        BorderStyle::Ridge => 4,
        BorderStyle::Outset => 3,
        BorderStyle::Groove => 2,
        BorderStyle::Inset => 1,
        BorderStyle::None | BorderStyle::Hidden => 0,
    };
    if candidates.iter().any(|c| c.1 == BorderStyle::Hidden) {
        return CollapsedEdge::NONE;
    }
    let mut best = CollapsedEdge::NONE;
    for &(width, style, color) in candidates {
        if width <= 0.0 {
            continue;
        }
        if width > best.width || (width == best.width && rank(style) > rank(best.style)) {
            best = CollapsedEdge {
                width,
                style,
                color,
            };
        }
    }
    best
}

/// Resolve the edges of a collapsed borders table, lay each cell out as if its border were half
/// of the widest edge along each of its sides, and return the edges and the table's border.
fn collapse_borders(
    doc: &BaseDocument,
    table_id: NodeId,
    cells: &mut [TableCell],
    rows: &[TableRow],
    columns: &[TableColumn],
    num_columns: usize,
) -> (CollapsedBorders, taffy::Rect<taffy::LengthPercentage>) {
    let num_rows = rows.len();
    // The cell occupying each grid slot
    let mut owner: Vec<Option<usize>> = vec![None; num_rows * num_columns];
    for (index, cell) in cells.iter().enumerate() {
        let (row, column) = (cell.row as usize, cell.column as usize);
        for r in row..(row + cell.rowspan as usize).min(num_rows) {
            for c in column..(column + cell.colspan as usize).min(num_columns) {
                owner[r * num_columns + c] = Some(index);
            }
        }
    }
    let slot = |r: usize, c: usize| owner[r * num_columns + c];
    let cell_side = |cell: Option<usize>, side: usize| {
        cell.and_then(|index| side_border(doc, cells[index].node_id, side))
    };
    let column = |c: usize| columns.get(c).map(|column| column.node_id);
    let column_group = |c: usize| columns.get(c).and_then(|column| column.group);
    let mut candidates = Vec::new();

    let mut horizontal = Vec::with_capacity((num_rows + 1) * num_columns);
    for r in 0..=num_rows {
        for c in 0..num_columns {
            let above = (r > 0).then(|| slot(r - 1, c)).flatten();
            let below = (r < num_rows).then(|| slot(r, c)).flatten();
            if above.is_some() && above == below {
                horizontal.push(CollapsedEdge::NONE);
                continue;
            }
            let row_above = r.checked_sub(1).and_then(|r| rows.get(r));
            let row_below = rows.get(r);
            let group_above = row_above.and_then(|row| row.group);
            let group_below = row_below.and_then(|row| row.group);
            candidates.clear();
            candidates.extend(cell_side(above, 2));
            candidates.extend(cell_side(below, 0));
            candidates.extend(row_above.and_then(|row| side_border(doc, row.node_id, 2)));
            candidates.extend(row_below.and_then(|row| side_border(doc, row.node_id, 0)));
            if group_above != group_below {
                candidates.extend(group_above.and_then(|id| side_border(doc, id, 2)));
                candidates.extend(group_below.and_then(|id| side_border(doc, id, 0)));
            }
            if r == 0 || r == num_rows {
                let side = if r == 0 { 0 } else { 2 };
                candidates.extend(column(c).and_then(|id| side_border(doc, id, side)));
                candidates.extend(column_group(c).and_then(|id| side_border(doc, id, side)));
                candidates.extend(side_border(doc, table_id, side));
            }
            horizontal.push(resolve_edge(&candidates));
        }
    }

    let mut vertical = Vec::with_capacity(num_rows * (num_columns + 1));
    for r in 0..num_rows {
        for c in 0..=num_columns {
            let left = (c > 0).then(|| slot(r, c - 1)).flatten();
            let right = (c < num_columns).then(|| slot(r, c)).flatten();
            if left.is_some() && left == right {
                vertical.push(CollapsedEdge::NONE);
                continue;
            }
            candidates.clear();
            candidates.extend(cell_side(left, 1));
            candidates.extend(cell_side(right, 3));
            if c == 0 || c == num_columns {
                let side = if c == 0 { 3 } else { 1 };
                candidates.extend(
                    rows.get(r)
                        .and_then(|row| side_border(doc, row.node_id, side)),
                );
                candidates.extend(
                    rows.get(r)
                        .and_then(|row| row.group)
                        .and_then(|id| side_border(doc, id, side)),
                );
            }
            candidates.extend(
                c.checked_sub(1)
                    .and_then(column)
                    .and_then(|id| side_border(doc, id, 1)),
            );
            candidates.extend(column(c).and_then(|id| side_border(doc, id, 3)));
            let group_left = c.checked_sub(1).and_then(column_group);
            let group_right = column_group(c);
            if group_left != group_right {
                candidates.extend(group_left.and_then(|id| side_border(doc, id, 1)));
                candidates.extend(group_right.and_then(|id| side_border(doc, id, 3)));
            }
            if c == 0 || c == num_columns {
                candidates.extend(side_border(doc, table_id, if c == 0 { 3 } else { 1 }));
            }
            vertical.push(resolve_edge(&candidates));
        }
    }

    let h = |r: usize, c: usize| horizontal[r * num_columns + c].width;
    let v = |r: usize, c: usize| vertical[r * (num_columns + 1) + c].width;
    for cell in cells.iter_mut() {
        let (row, column) = (cell.row as usize, cell.column as usize);
        let rows_spanned = row..(row + cell.rowspan as usize).min(num_rows);
        let columns_spanned = column..(column + cell.colspan as usize).min(num_columns);
        let (bottom, right) = (rows_spanned.end, columns_spanned.end);
        let widest = |widths: &mut dyn Iterator<Item = f32>| widths.fold(0.0f32, f32::max) / 2.0;
        let half = [
            widest(&mut columns_spanned.clone().map(|c| h(row, c))),
            widest(&mut rows_spanned.clone().map(|r| v(r, right))),
            widest(&mut columns_spanned.clone().map(|c| h(bottom, c))),
            widest(&mut rows_spanned.clone().map(|r| v(r, column))),
        ];
        // The cell's own layout keeps its own borders, so its margins make up the difference: its
        // margin box spans its grid slots and its content sits half of each resolved edge inside them.
        let own =
            [0, 1, 2, 3].map(|side| side_border(doc, cell.node_id, side).map_or(0.0, |b| b.0));
        cell.style.border = taffy::Rect {
            top: style_helpers::length(own[0]),
            right: style_helpers::length(own[1]),
            bottom: style_helpers::length(own[2]),
            left: style_helpers::length(own[3]),
        };
        cell.style.margin = taffy::Rect {
            top: style_helpers::length(half[0] - own[0]),
            right: style_helpers::length(half[1] - own[1]),
            bottom: style_helpers::length(half[2] - own[2]),
            left: style_helpers::length(half[3] - own[3]),
        };
    }
    let widest = |widths: &mut dyn Iterator<Item = f32>| {
        style_helpers::length(widths.fold(0.0f32, f32::max) / 2.0)
    };
    let table_border = taffy::Rect {
        top: widest(&mut (0..num_columns).map(|c| h(0, c))),
        bottom: widest(&mut (0..num_columns).map(|c| h(num_rows, c))),
        left: widest(&mut (0..num_rows).map(|r| v(r, 0))),
        right: widest(&mut (0..num_rows).map(|r| v(r, num_columns))),
    };
    (
        CollapsedBorders {
            rows: num_rows,
            columns: num_columns,
            horizontal,
            vertical,
        },
        table_border,
    )
}

/// Collect `<col>` elements (and `display: table-column` elements) along with their
/// widths, which take precedence over cell widths in the fixed table layout algorithm.
/// Columns without a specified width are recorded as `auto`.
fn collect_columns(
    doc: &mut BaseDocument,
    node_id: NodeId,
    wm: WritingMode,
    columns: &mut Vec<TableColumn>,
    column_sizes: &mut Vec<TrackSizingFunction>,
) {
    let node = &doc.nodes[node_id];
    if !node.is_element() {
        return;
    }
    let Some(display) = node.display_style() else {
        return;
    };

    match display.inside() {
        DisplayInside::TableColumnGroup => {
            let first_column = columns.len();
            let children = std::mem::take(&mut doc.nodes[node_id].children);
            for child_id in children.iter().copied() {
                collect_columns(doc, child_id, wm, columns, column_sizes);
            }
            doc.nodes[node_id].children = children;
            for column in &mut columns[first_column..] {
                column.group.get_or_insert(node_id);
            }
        }
        DisplayInside::TableColumn => {
            let style = table_taffy_style(&node.primary_styles().unwrap(), wm);
            let span: u16 = node
                .attr(local_name!("span"))
                .and_then(|val| val.parse::<u16>().ok())
                .map(|v| v.max(1))
                .unwrap_or(1);
            let column: TrackSizingFunction = match style.size.width.tag() {
                taffy::CompactLength::LENGTH_TAG => {
                    // A definite `max-width` clamps the column width; a zero width is treated as auto
                    let mut width = style.size.width.value();
                    if style.max_size.width.into_raw().tag() == taffy::CompactLength::LENGTH_TAG {
                        width = width.min(style.max_size.width.into_raw().value());
                    }
                    if width > 0.0 {
                        style_helpers::length(width)
                    } else {
                        style_helpers::auto()
                    }
                }
                taffy::CompactLength::PERCENT_TAG => {
                    style_helpers::percent(style.size.width.value())
                }
                // Browsers treat calc() widths on columns as auto
                _ => style_helpers::auto(),
            };
            // A definite `min-width` on a column acts as a floor on its width
            let column = match style.min_size.width.into_raw().tag() {
                taffy::CompactLength::LENGTH_TAG if column.max.is_auto() => style_helpers::minmax(
                    style_helpers::length(style.min_size.width.into_raw().value()),
                    style_helpers::auto(),
                ),
                _ => column,
            };
            for _ in 0..span {
                columns.push(TableColumn {
                    node_id,
                    group: None,
                });
                column_sizes.push(column);
            }
        }
        _ => {}
    }
}

#[allow(clippy::too_many_arguments)]
fn collect_table_cells(
    doc: &mut BaseDocument,
    node_id: NodeId,
    wm: WritingMode,
    is_fixed: bool,
    border_collapse: BorderCollapse,
    row: &mut u16,
    cursor: &mut ColumnCursor,
    cells: &mut Vec<TableCell>,
    oof_children: &mut Vec<(NodeId, taffy::Position)>,
    rows: &mut Vec<TableRow>,
    columns: &mut Vec<TrackSizingFunction>,
    first_cell_border: &mut Option<ServoArc<Border>>,
    percent_columns: &mut Vec<(u16, f32, f32)>,
) {
    let node = &mut doc.nodes[node_id];

    if !node.is_element() {
        return;
    }

    let Some(display) = node.display_style() else {
        #[cfg(feature = "tracing")]
        tracing::info!("Ignoring table descendent because it has no styles");
        return;
    };

    if display.outside() == DisplayOutside::None {
        node.remove_damage(CONSTRUCT_DESCENDENT | CONSTRUCT_FC | CONSTRUCT_BOX);
        return;
    }

    // Absolutely positioned boxes are out-of-flow: they are laid out by their containing
    // block rather than as part of the table grid.
    let position = node.primary_styles().unwrap().clone_position();
    if position.is_absolutely_positioned() {
        oof_children.push((node_id, stylo_taffy::convert::position(position)));
        return;
    }

    match display.inside() {
        DisplayInside::TableRowGroup
        | DisplayInside::TableHeaderGroup
        | DisplayInside::TableFooterGroup
        | DisplayInside::Contents => {
            let first_row = rows.len();
            let children = std::mem::take(&mut doc.nodes[node_id].children);
            for child_id in children.iter().copied() {
                doc.nodes[child_id]
                    .remove_damage(CONSTRUCT_DESCENDENT | CONSTRUCT_FC | CONSTRUCT_BOX);
                collect_table_cells(
                    doc,
                    child_id,
                    wm,
                    is_fixed,
                    border_collapse,
                    row,
                    cursor,
                    cells,
                    oof_children,
                    rows,
                    columns,
                    first_cell_border,
                    percent_columns,
                );
            }
            doc.nodes[node_id].children = children;
            if display.inside() != DisplayInside::Contents {
                for row in &mut rows[first_row..] {
                    row.group.get_or_insert(node_id);
                }
            }
        }
        DisplayInside::TableRow => {
            node.remove_damage(CONSTRUCT_DESCENDENT | CONSTRUCT_FC | CONSTRUCT_BOX);
            *row += 1;
            cursor.start_row();

            let height = node.primary_styles().and_then(|style| {
                let height = stylo_taffy::convert::dimension(style.get_height());
                (height.tag() == taffy::CompactLength::LENGTH_TAG).then(|| height.value())
            });
            rows.push(TableRow {
                node_id,
                group: None,
                height,
                is_constrained: height.is_some(),
            });

            let children = std::mem::take(&mut doc.nodes[node_id].children);
            for child_id in children.iter().copied() {
                collect_table_cells(
                    doc,
                    child_id,
                    wm,
                    is_fixed,
                    border_collapse,
                    row,
                    cursor,
                    cells,
                    oof_children,
                    rows,
                    columns,
                    first_cell_border,
                    percent_columns,
                );
            }
            doc.nodes[node_id].children = children;
        }
        DisplayInside::TableCell => {
            // node.remove_damage(CONSTRUCT_DESCENDENT | CONSTRUCT_FC | CONSTRUCT_BOX);
            let stylo_style = &node.primary_styles().unwrap();
            let colspan: u16 = node
                .attr(local_name!("colspan"))
                .and_then(|val| val.parse::<u16>().ok())
                .map(|v| v.clamp(1, 1000))
                .unwrap_or(1);
            let rowspan: u16 = node
                .attr(local_name!("rowspan"))
                .and_then(|val| val.parse::<u16>().ok())
                .map(|v| v.clamp(1, 65534))
                .unwrap_or(1);
            let mut style = table_taffy_style(stylo_style, wm);
            let col = cursor.next_free();

            // In the collapsed borders model the borders are laid out as gutters between
            // the cells (see the table's `gap`) rather than as part of the cells
            if border_collapse == BorderCollapse::Collapse {
                style.border = taffy::Rect::ZERO.map(style_helpers::length);
            }

            if first_cell_border.is_none() {
                *first_cell_border = Some(stylo_style.clone_border());
            }

            // In the fixed table layout algorithm the widths of columns are not
            // affected by cell contents, so cells must not impose a min-content
            // floor on their tracks.
            if is_fixed {
                style.min_size.width = style_helpers::length(0.0);
            }

            // Column widths from `<col>` elements take precedence over cell widths
            let col_needs_width =
                (col as usize) >= columns.len() || columns[col as usize].max.is_auto();
            if *row == 1 && col_needs_width {
                let column: TrackSizingFunction = match style.size.width.tag() {
                    taffy::CompactLength::LENGTH_TAG => {
                        let len = style.size.width.value();
                        let padding = style.padding.resolve_or_zero(None, resolve_calc_value);
                        let border = style.border.resolve_or_zero(None, resolve_calc_value);
                        match style.box_sizing {
                            taffy::BoxSizing::ContentBox => style_helpers::length(
                                len + padding.left + padding.right + border.left + border.right,
                            ),
                            taffy::BoxSizing::BorderBox => style_helpers::length(len),
                        }
                    }
                    taffy::CompactLength::PERCENT_TAG => {
                        if is_fixed {
                            let extra = match style.box_sizing {
                                taffy::BoxSizing::ContentBox => {
                                    let padding =
                                        style.padding.resolve_or_zero(None, resolve_calc_value);
                                    let border =
                                        style.border.resolve_or_zero(None, resolve_calc_value);
                                    padding.left + padding.right + border.left + border.right
                                }
                                taffy::BoxSizing::BorderBox => 0.0,
                            };
                            // Resolved in `build_table_context` once the column count is known
                            percent_columns.push((col, style.size.width.value(), extra));
                            style_helpers::percent(style.size.width.value())
                        } else {
                            style_helpers::auto()
                        }
                    }
                    taffy::CompactLength::AUTO_TAG => style_helpers::auto(),
                    // Dimension values are always length, percentage, auto or calc(),
                    // so any other tag is a calc() value. Pass it through so that
                    // Taffy resolves it against the table's inner width.
                    _ => style.size.width.into(),
                };
                if (col as usize) < columns.len() {
                    if !column.max.is_auto() {
                        columns[col as usize] = column;
                    }
                } else {
                    columns.resize(col as usize, style_helpers::auto());
                    columns.push(column);
                }
            }

            // The margin properties do not apply to table-internal elements
            style.margin = taffy::Rect::ZERO.map(style_helpers::length);

            // Let Taffy auto-place the column. Combined with
            // `grid_auto_flow: RowDense` set on the table root, each cell
            // scans from the first track in its row for a free position,
            // which makes cells automatically skip columns occupied by
            // rowspan cells from earlier rows.
            style.grid_column = taffy::Line {
                start: style_helpers::auto(),
                end: style_helpers::span(colspan),
            };
            style.grid_row = taffy::Line {
                start: style_helpers::line(*row as i16),
                end: style_helpers::span(rowspan),
            };
            if rowspan == 1 && style.size.height.tag() == taffy::CompactLength::LENGTH_TAG {
                if let Some(row) = rows.last_mut() {
                    row.is_constrained = true;
                }
            }

            style.size.width = style_helpers::auto();
            cells.push(TableCell {
                node_id,
                row: row.saturating_sub(1),
                column: col,
                colspan,
                rowspan,
                style,
            });

            cursor.place(colspan, rowspan);
        }
        DisplayInside::Flow
        | DisplayInside::FlowRoot
        | DisplayInside::Flex
        | DisplayInside::Grid
        | DisplayInside::GridLanes
        | DisplayInside::Ruby
        | DisplayInside::RubyBase
        | DisplayInside::RubyBaseContainer
        | DisplayInside::RubyText
        | DisplayInside::RubyTextContainer
        | DisplayInside::WebkitBox
        | DisplayInside::Math => {
            node.remove_damage(CONSTRUCT_DESCENDENT | CONSTRUCT_FC | CONSTRUCT_BOX);
            // Probably a table caption: ignore
            // println!(
            //     "Warning: ignoring non-table typed descendent of table ({:?})",
            //     display.inside()
            // );
        }
        DisplayInside::TableColumnGroup | DisplayInside::TableColumn | DisplayInside::Table => {
            node.remove_damage(CONSTRUCT_DESCENDENT | CONSTRUCT_FC | CONSTRUCT_BOX);
            //Ignore
        }
        DisplayInside::None => {
            node.remove_damage(CONSTRUCT_DESCENDENT | CONSTRUCT_FC | CONSTRUCT_BOX);
            // Ignore
        }
    }
}

/// The table's style with each column's width set by the auto table layout algorithm, as
/// Chromium sizes them (CSS Tables 3 §3.9.3, "Width distribution"): each column's min-content
/// and max-content widths from its cells, then the table's width shared out between them through
/// the min-content, min-content-percentage, min-content-specified and max-content guesses. Taffy's
/// grid would instead share free space out equally. `None` for the fixed algorithm.
pub(crate) fn auto_layout_style(
    wrapper: &mut TableTreeWrapper,
    inputs: taffy::LayoutInput,
) -> Option<taffy::Style<Atom>> {
    let ctx = Arc::clone(&wrapper.ctx);
    let columns = ctx.style.grid_template_columns.len();
    if ctx.is_fixed || columns == 0 {
        return None;
    }
    // Each column's min-content and max-content width, percentage and whether a length sets it
    let mut min = vec![0.0f32; columns];
    let mut max = vec![0.0f32; columns];
    let mut percent: Vec<Option<f32>> = vec![None; columns];
    let mut specified = vec![false; columns];
    let mut by_span: Vec<(usize, usize, f32, f32)> = Vec::new();
    for (index, cell) in ctx.cells.iter().enumerate() {
        let probe = |wrapper: &mut TableTreeWrapper, sizing_mode, space| {
            let input = taffy::LayoutInput {
                run_mode: taffy::RunMode::ComputeSize,
                sizing_mode,
                axis: taffy::RequestedAxis::Horizontal,
                known_dimensions: taffy::Size::NONE,
                known_dimensions_are_definite: taffy::Size {
                    width: true,
                    height: true,
                },
                parent_size: taffy::Size::NONE,
                available_space: taffy::Size {
                    width: space,
                    height: taffy::AvailableSpace::MaxContent,
                },
                vertical_margins_are_collapsible: taffy::Line::FALSE,
            };
            wrapper
                .compute_child_layout(taffy::NodeId::from(index), input)
                .size
                .width
        };
        let margin = cell
            .style
            .margin
            .resolve_or_zero(None, super::resolve_calc_value);
        let margin = margin.left + margin.right;
        // A cell's min-content contribution is at least its own length `width` and `min-width`
        // (CSS Tables 3 §3.9.2), which the content-size probe leaves out.
        let own = [cell.style.size.width, cell.style.min_size.width.into()]
            .into_iter()
            .filter(|d| d.tag() == taffy::CompactLength::LENGTH_TAG)
            .map(|d| d.value())
            .fold(0.0f32, f32::max);
        let own = if own > 0.0 && cell.style.box_sizing == taffy::BoxSizing::ContentBox {
            let padding = cell
                .style
                .padding
                .resolve_or_zero(None, super::resolve_calc_value);
            let border = cell
                .style
                .border
                .resolve_or_zero(None, super::resolve_calc_value);
            own + padding.left + padding.right + border.left + border.right
        } else {
            own
        };
        let cell_min = probe(
            wrapper,
            taffy::SizingMode::ContentSize,
            taffy::AvailableSpace::MinContent,
        )
        .max(own)
            + margin;
        let cell_max = probe(
            wrapper,
            taffy::SizingMode::InherentSize,
            taffy::AvailableSpace::MaxContent,
        )
        .max(cell_min - margin)
            + margin;
        let column = cell.column as usize;
        if cell.colspan > 1 {
            by_span.push((column, cell.colspan as usize, cell_min, cell_max));
            continue;
        }
        let (Some(col_min), Some(col_max)) = (min.get_mut(column), max.get_mut(column)) else {
            continue;
        };
        *col_min = col_min.max(cell_min);
        *col_max = col_max.max(cell_max);
        let width = wrapper.doc.nodes[cell.node_id]
            .primary_styles()
            .map(|style| stylo_taffy::convert::dimension(&style.get_position().width));
        match width.map(|width| width.tag()) {
            Some(taffy::CompactLength::LENGTH_TAG) => specified[column] = true,
            Some(taffy::CompactLength::PERCENT_TAG) => {
                let value = width.map_or(0.0, |w| w.value());
                percent[column] = Some(percent[column].map_or(value, |p: f32| p.max(value)));
            }
            _ => {}
        }
    }
    // `<col>` widths
    for (column, col) in ctx.columns.iter().enumerate().take(columns) {
        let Some(style) = wrapper.doc.nodes[col.node_id].primary_styles() else {
            continue;
        };
        let width = stylo_taffy::convert::dimension(&style.get_position().width);
        match width.tag() {
            taffy::CompactLength::LENGTH_TAG => {
                specified[column] = true;
                max[column] = max[column].max(width.value());
            }
            taffy::CompactLength::PERCENT_TAG => percent[column] = Some(width.value()),
            _ => {}
        }
    }
    for column in 0..columns {
        max[column] = max[column].max(min[column]);
    }
    // Cells spanning columns: what they need beyond their columns goes to those columns in proportion
    // to their max-content widths (equally when those are all zero).
    // shortcut: Chromium's colspan distribution also weighs percentage and specified columns; a spanning
    // cell wider than its columns among those can differ from it, match it if a fixture needs it.
    let gap = ctx.style.gap.width.into_raw().value();
    by_span.sort_by_key(|span| span.1);
    for (column, span, cell_min, cell_max) in by_span {
        let range = column..(column + span).min(columns);
        let inner = gap * (range.len().saturating_sub(1)) as f32;
        let max_c = max.clone();
        let weights: f32 = max_c[range.clone()].iter().sum();
        for (widths, need) in [(&mut min, cell_min - inner), (&mut max, cell_max - inner)] {
            let have: f32 = widths[range.clone()].iter().sum();
            if need <= have {
                continue;
            }
            for c in range.clone() {
                let share = if weights > 0.0 {
                    max_c[c] / weights
                } else {
                    1.0 / range.len() as f32
                };
                widths[c] += (need - have) * share;
            }
        }
        for c in range {
            max[c] = max[c].max(min[c]);
        }
    }

    // The table's width: its specified width, or the available space between its min-content and
    // max-content widths, never below its min-content width
    let style = &ctx.style;
    let padding = style
        .padding
        .resolve_or_zero(inputs.parent_size.width, super::resolve_calc_value);
    let border = style
        .border
        .resolve_or_zero(inputs.parent_size.width, super::resolve_calc_value);
    let around =
        padding.left + padding.right + border.left + border.right + gap * (columns - 1) as f32;
    let sum_min: f32 = min.iter().sum();
    let sum_max: f32 = max.iter().sum();
    // Percentage columns widen the max-content table so that each gets its percentage
    let total_percent: f32 = percent.iter().flatten().sum::<f32>().min(1.0);
    let mut grid_max = sum_max;
    for column in 0..columns {
        if let Some(p) = percent[column].filter(|p| *p > 0.0) {
            grid_max = grid_max.max(max[column] / p);
        }
    }
    let rest: f32 = (0..columns)
        .filter(|c| percent[*c].is_none())
        .map(|c| max[c])
        .sum();
    if total_percent < 1.0 {
        grid_max = grid_max.max(rest / (1.0 - total_percent));
    }
    let table_min = sum_min + around;
    let table_max = grid_max.max(sum_min) + around;
    let width = style
        .size
        .width
        .maybe_resolve(inputs.parent_size.width, super::resolve_calc_value)
        .map(|w| match style.box_sizing {
            taffy::BoxSizing::BorderBox => w,
            taffy::BoxSizing::ContentBox => {
                w + padding.left + padding.right + border.left + border.right
            }
        });
    let target = match (inputs.known_dimensions.width, width) {
        (Some(known), _) => known,
        (None, Some(width)) => width,
        (None, None) => match inputs.available_space.width {
            taffy::AvailableSpace::Definite(space) => space.clamp(table_min, table_max),
            taffy::AvailableSpace::MinContent => table_min,
            taffy::AvailableSpace::MaxContent => table_max,
        },
    };
    let content = (target.max(table_min) - around).max(0.0);

    // The guesses: min-content; percentage columns at their percentage; specified columns at their
    // max-content width; every column at its max-content width
    let kind = |c: usize| match (percent[c], specified[c]) {
        (Some(_), _) => 0,
        (None, true) => 1,
        (None, false) => 2,
    };
    let at_percent = |c: usize| percent[c].map_or(min[c], |p| min[c].max(p * content));
    let guesses: [Vec<f32>; 4] = [
        min.clone(),
        (0..columns)
            .map(|c| if kind(c) == 0 { at_percent(c) } else { min[c] })
            .collect(),
        (0..columns)
            .map(|c| match kind(c) {
                0 => at_percent(c),
                1 => max[c],
                _ => min[c],
            })
            .collect(),
        (0..columns)
            .map(|c| if kind(c) == 0 { at_percent(c) } else { max[c] })
            .collect(),
    ];
    let sums: Vec<f32> = guesses.iter().map(|g| g.iter().sum()).collect();
    let mut widths = guesses[0].clone();
    if content > sums[0] {
        let last = guesses.len() - 1;
        match (0..last).find(|&k| content <= sums[k + 1]) {
            Some(k) => {
                let t = if sums[k + 1] > sums[k] {
                    (content - sums[k]) / (sums[k + 1] - sums[k])
                } else {
                    1.0
                };
                for c in 0..columns {
                    widths[c] = guesses[k][c] + (guesses[k + 1][c] - guesses[k][c]) * t;
                }
            }
            None => {
                // Past the max-content guess: auto columns take the excess in proportion to their
                // max-content widths, else specified ones, else percentage ones by their percentage
                widths = guesses[last].clone();
                let excess = content - sums[last];
                let weight = |c: usize, k: usize| {
                    if kind(c) != k {
                        0.0
                    } else if k == 0 {
                        percent[c].unwrap_or(0.0)
                    } else {
                        max[c]
                    }
                };
                let pick = [2, 1, 0]
                    .into_iter()
                    .find(|&k| (0..columns).any(|c| kind(c) == k));
                if let Some(k) = pick {
                    let total: f32 = (0..columns).map(|c| weight(c, k)).sum();
                    let count = (0..columns).filter(|&c| kind(c) == k).count() as f32;
                    for c in 0..columns {
                        if kind(c) == k {
                            widths[c] += excess
                                * if total > 0.0 {
                                    weight(c, k) / total
                                } else {
                                    1.0 / count
                                };
                        }
                    }
                }
            }
        }
    }
    let mut style = ctx.style.clone();
    style.grid_template_columns = widths.into_iter().map(style_helpers::length).collect();
    Some(style)
}

pub struct RangeIter(Range<usize>);

impl Iterator for RangeIter {
    type Item = taffy::NodeId;

    fn next(&mut self) -> Option<Self::Item> {
        self.0.next().map(taffy::NodeId::from)
    }
}

impl taffy::TraversePartialTree for TableTreeWrapper<'_, '_> {
    type ChildIter<'a>
        = RangeIter
    where
        Self: 'a;

    #[inline(always)]
    fn child_ids(&self, _node_id: taffy::NodeId) -> Self::ChildIter<'_> {
        RangeIter(0..self.ctx.cells.len())
    }

    #[inline(always)]
    fn child_count(&self, _node_id: taffy::NodeId) -> usize {
        self.ctx.cells.len()
    }

    #[inline(always)]
    fn get_child_id(&self, _node_id: taffy::NodeId, index: usize) -> taffy::NodeId {
        index.into()
    }
}
impl taffy::TraverseTree for TableTreeWrapper<'_, '_> {}

impl taffy::LayoutPartialTree for TableTreeWrapper<'_, '_> {
    type CoreContainerStyle<'a>
        = &'a taffy::Style<Atom>
    where
        Self: 'a;

    type CustomIdent = Atom;

    fn get_core_container_style(&self, _node_id: taffy::NodeId) -> &taffy::Style<Atom> {
        self.style.as_ref().unwrap_or(&self.ctx.style)
    }

    fn resolve_calc_value(&self, calc: CalcHandle, parent_size: f32) -> f32 {
        resolve_calc_value(calc, parent_size)
    }

    fn set_unrounded_layout(&mut self, node_id: taffy::NodeId, layout: &taffy::Layout) {
        let node_id = crate::taffy_node_id(self.ctx.cells[usize::from(node_id)].node_id);
        self.doc.set_unrounded_layout(node_id, layout)
    }

    fn compute_child_layout(
        &mut self,
        node_id: taffy::NodeId,
        inputs: taffy::tree::LayoutInput,
    ) -> taffy::LayoutOutput {
        let cell = &self.ctx.cells[usize::from(node_id)];
        let node_id = crate::taffy_node_id(cell.node_id);
        self.doc.compute_child_layout(node_id, inputs)
    }
}

impl taffy::LayoutGridContainer for TableTreeWrapper<'_, '_> {
    type GridContainerStyle<'a>
        = &'a taffy::Style<Atom>
    where
        Self: 'a;

    type GridItemStyle<'a>
        = &'a taffy::Style<Atom>
    where
        Self: 'a;

    fn get_grid_container_style(&self, node_id: taffy::NodeId) -> Self::GridContainerStyle<'_> {
        self.get_core_container_style(node_id)
    }

    fn get_grid_child_style(&self, child_node_id: taffy::NodeId) -> Self::GridItemStyle<'_> {
        &self.ctx.cells[usize::from(child_node_id)].style
    }

    fn set_detailed_grid_info(
        &mut self,
        _node_id: taffy::NodeId,
        detailed_grid_info: DetailedGridInfo<Atom>,
    ) {
        *self.ctx.computed_grid_info.borrow_mut() = Some(detailed_grid_info);
    }
}
