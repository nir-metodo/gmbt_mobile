// The quote screen opened from a LEAD lives inside the Leads tab stack. Pushing "/more/quotes/[id]" from a lead switched to the
// More tab, so the quote stayed mounted there after the user went back: the "More" tab kept showing the (new) quote form,
// whose back button replaced it with the lead again — an endless lead ⇄ quote ⇄ leads loop. Same screen, different stack.
export { default } from '../../more/quotes/[id]';
