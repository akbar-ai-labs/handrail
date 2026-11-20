# The research behind Handrail

Handrail's checklist, scoring and wording are original to this project. The ideas behind them have been studied for years by people who did the hard research, and we credit their work here. Read the originals; they go deeper than any checklist can.

- **Google PAIR: People + AI Guidebook.** Mental models, explainability and trust, feedback and control, and errors and graceful failure. https://pair.withgoogle.com/guidebook/
- **Microsoft: Guidelines for Human-AI Interaction (HAX Toolkit).** Research-backed guidelines for how AI systems should behave before, during and after an interaction, and when wrong. https://www.microsoft.com/en-us/haxtoolkit/ai-guidelines/
- **Apple: Human Interface Guidelines, Machine learning.** Designing for imperfect predictions, corrections, attributions and confidence. https://developer.apple.com/design/human-interface-guidelines/machine-learning
- **Nielsen Norman Group: AI articles and studies.** Usability research on how people actually use generative AI tools. https://www.nngroup.com/topic/ai/
- **OWASP: Top 10 for LLM Applications.** Prompt injection, excessive agency and insecure output handling, which underpin `handrail-agent`. https://genai.owasp.org/

## How Handrail differs

These guides explain *what* good looks like. Handrail turns that into something a **coding agent applies while it builds**:
- data contracts the UI depends on, such as the answer envelope, risk classes and single-use approvals;
- server-side enforcement;
- failure states;
- a repeatable 0–100 score with evidence.

Where Handrail is stricter than these guides (for example, approvals enforced on the server, or never showing a number built from missing inputs), that's a deliberate choice made from building enterprise AI products.

If we've missed a source that shaped these ideas, please open an issue and we'll add it.
