// The console's label style, defined once.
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
// Mono, because index.css already reserves JetBrains Mono for exactly this role
// (labels, badges, tags, code) and a label set in the body face is the odd one
// out. Sentence case, because the app's voice is lowercase and fifteen headings
// in caps shout over it. Muted and a step below the body text, so a label is
// chrome that introduces data rather than a row competing with it - the job
// weight and capitals were doing before, less quietly.
export const labelClass = 'font-mono text-2xs font-medium text-muted-foreground'
