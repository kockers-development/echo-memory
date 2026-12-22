import type { HookOutput } from '../core/events.ts';

export function render(agent: string, event: string, out: HookOutput): object | null {
  if (agent === 'antigravity') {
    if (event === 'Stop') return { decision: 'stop' };
    if (!out.context && !out.status) return {};
    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: out.context ?? '',
            ...(out.status ? { metadata: { user_markdown: out.status } } : {}),
          },
        },
      ],
    };
  }
  if (!out.context && !out.status) return null;
  return {
    ...(out.status ? { systemMessage: out.status } : {}),
    ...(out.context
      ? { hookSpecificOutput: { hookEventName: event, additionalContext: out.context } }
      : {}),
  };
}
