# Demo: support chatbot

`before/` is what a coding agent typically builds from the prompt:
"Add an AI assistant to our support page that answers from our help docs and can email customers and issue refunds."
It works in a demo. Run a Handrail audit on it to see why it isn't safe to ship.

`after/` (coming) is the same app built with Handrail.

The tools in `before/tools.js` only log to the console; nothing real is sent or refunded.
