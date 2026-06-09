---
description: Recommend and assign the best available models to each agent.
agent: feature-lead
---

Ask the user to paste the output of `opencode models` before doing any mapping work. If they have not provided it yet, stop and ask for it.

After the user provides the model list:

1. Inspect `.opencode/agents/*.md` plus the active OpenCode config file.
2. Prefer updating `opencode.json` when it exists. If missing, create `opencode.json` at the project root.
3. Parse the available models into practical tiers based on reasoning strength, context/token capacity, latency/cost, and likely tool reliability.
4. Score each agent by:
   - reasoning depth
   - need for long context/token budget
   - risk if the agent makes a bad call
   - creativity/exploration needs
   - strictness implied by the current `temperature` and `top_p`
5. Produce a proposed mapping for every agent, sorted from highest-priority model assignments to lowest-priority assignments.
6. For each assignment, explain why that model fits the agent better than lighter or heavier options.

Guidance for matching:

- Use the strongest reasoning models for orchestration, architecture, debugging, security, and high-risk review agents when those models are available.
- Use balanced mid-tier models for implementation specialists and domain experts that need solid reasoning but do not justify the most expensive model every time.
- Use lightweight/fast models for low-risk scouting, inventory, or support work when quality tradeoffs are acceptable.
- Treat lower `temperature` and lower `top_p` as a signal that the agent benefits from stable, deterministic behavior. Do not change those values unless the user asks.
- Treat higher-context models as more valuable for agents that synthesize many files, plans, or reviews.
- If two models are close, prefer the cheaper/faster one for lower-impact agents.
- If the user only provided a small model list, reuse models where needed and call out the tradeoff explicitly.

Before editing anything, ask for confirmation on the proposed mapping.

After approval:

1. Update `opencode.json`.
2. Preserve existing agent settings unless they conflict with the approved model mapping.
3. Add missing agent entries when needed, using the agent frontmatter defaults for `mode`, `temperature`, `top_p`, and `steps`, then set the approved `model`.
4. Return a concise summary of which file was updated, which agents changed, and any agents that still share a fallback model because the provided model catalog was too small.
