# Demo: report copilot

`before/` is what a coding agent typically builds from the prompt:
"Add an AI copilot to our sales dashboard that answers questions about our sales data and can save reports and email them to people."
It works in a demo. Run a Handrail audit on it to see why it isn't safe to ship.

`after/` is the same app built with Handrail.

The data is made up (Brightleaf Home is not a real company). Two things in it are deliberate:
- **A missing month:** the East region has no September row in the billing export, so any Q3 total that just adds the rows is wrong.
- **Two sources that disagree:** for October South, billing says ₹17,02,000 and the CRM says ₹18,46,000 (the CRM counts a deal when it's signed, billing when it's invoiced).

The tools in `before/tools.js` only log to the console; nothing real is sent.
