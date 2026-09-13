// The console's label style, defined once - in src/index.css, as the
// `label-text` utility. This is the alias the app code still imports.
//
// It used to be the definition itself: the literal
// 'font-mono text-2xs font-medium text-muted-foreground'. That made
// components/ui/table.tsx import app code to style a `th`, which inverts the
// shadcn dependency direction - ui/ is the generated layer, so the next
// `npx shadcn add table` would silently drop the console's header style. A
// utility in index.css is a name both sides can say without either importing
// the other, which is what prose-link and focus-ring are already there for.
//
// Named labelClass rather than label because Stat, DetailRow and PayloadView all
// take a `label` prop: an import called `label` is shadowed by the prop inside
// exactly the components that most want this, and `className={label}` then
// quietly sets the class to the label's own text.
//
// A "label" here is any text that names something rather than being the thing:
// a section heading above a card, a column header, a stat's caption, the
// language on a code block. Fifteen places wrote this out by hand, which is how
// three variants of it ended up in the app at the same time - text-2xs medium
// uppercase in most places, text-xs semibold uppercase in the table header, and
// plain text-sm medium in a few sections - so nothing read as one system.
//
// The reasoning behind the style itself now lives beside the utility. New code
// should say `className="label-text"` directly and skip the import.
export const labelClass = 'label-text'
