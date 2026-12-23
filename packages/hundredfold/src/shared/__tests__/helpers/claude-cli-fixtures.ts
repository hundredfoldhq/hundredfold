/**
 * Replies captured from a real Claude Code CLI (2.1.x), with the account stripped.
 * `initialize` carries the model list; `get_usage` carries the account's rate limits.
 */

export const CLI_INITIALIZE_MODELS = [
  {
    "value": "default",
    "resolvedModel": "claude-opus-5-5",
    "displayName": "Default (recommended)",
    "description": "Opus 5.5 · For complex work and everyday tasks",
    "supportsEffort": true,
    "supportedEffortLevels": [
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ]
  },
  {
    "value": "opus",
    "resolvedModel": "claude-opus-5-5",
    "displayName": "Opus 5.5",
    "description": "For complex work and everyday tasks",
    "supportsEffort": true,
    "supportedEffortLevels": [
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ]
  },
  {
    "value": "fable",
    "resolvedModel": "claude-fable-5-2",
    "displayName": "Fable 5.2",
    "description": "For your toughest challenges",
    "supportsEffort": true,
    "supportedEffortLevels": [
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ]
  },
  {
    "value": "sonnet",
    "resolvedModel": "claude-sonnet-5-5",
    "displayName": "Sonnet 5.5",
    "description": "Most efficient for simpler tasks",
    "supportsEffort": true,
    "supportedEffortLevels": [
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ]
  },
  {
    "value": "haiku",
    "resolvedModel": "claude-haiku-5-5",
    "displayName": "Haiku 5.5",
    "description": "Fastest for quick answers",
    "supportsEffort": true,
    "supportedEffortLevels": [
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ]
  },
  {
    "value": "claude-fable-5-1",
    "resolvedModel": "claude-fable-5-1",
    "displayName": "Fable 5.1",
    "description": "For your toughest challenges",
    "overflow": true,
    "supportsEffort": true,
    "supportedEffortLevels": [
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ]
  },
  {
    "value": "claude-haiku-4-5-20251001",
    "resolvedModel": "claude-haiku-4-5-20251001",
    "displayName": "Haiku 4.5",
    "description": "Fastest for quick answers",
    "overflow": true
  },
  {
    "value": "claude-sonnet-5",
    "resolvedModel": "claude-sonnet-5",
    "displayName": "Sonnet 5",
    "description": "Most efficient for simpler tasks",
    "overflow": true,
    "supportsEffort": true,
    "supportedEffortLevels": [
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ]
  },
  {
    "value": "claude-opus-5",
    "resolvedModel": "claude-opus-5",
    "displayName": "Opus 5",
    "description": "For complex work and everyday tasks",
    "overflow": true,
    "supportsEffort": true,
    "supportedEffortLevels": [
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ]
  },
  {
    "value": "claude-fable-5",
    "resolvedModel": "claude-fable-5",
    "displayName": "Fable 5",
    "description": "For your toughest challenges",
    "overflow": true,
    "supportsEffort": true,
    "supportedEffortLevels": [
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ]
  },
  {
    "value": "claude-opus-4-8",
    "resolvedModel": "claude-opus-4-8",
    "displayName": "Opus 4.8",
    "description": "For complex work and everyday tasks",
    "overflow": true,
    "supportsEffort": true,
    "supportedEffortLevels": [
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ]
  },
  {
    "value": "claude-opus-4-7",
    "resolvedModel": "claude-opus-4-7",
    "displayName": "Opus 4.7",
    "description": "For complex work and everyday tasks",
    "overflow": true,
    "supportsEffort": true,
    "supportedEffortLevels": [
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ]
  },
  {
    "value": "claude-opus-4-6",
    "resolvedModel": "claude-opus-4-6",
    "displayName": "Opus 4.6",
    "description": "For complex work and everyday tasks",
    "overflow": true,
    "supportsEffort": true,
    "supportedEffortLevels": [
      "low",
      "medium",
      "high",
      "max"
    ]
  },
  {
    "value": "claude-sonnet-4-6",
    "resolvedModel": "claude-sonnet-4-6",
    "displayName": "Sonnet 4.6",
    "description": "Most efficient for simpler tasks",
    "overflow": true,
    "supportsEffort": true,
    "supportedEffortLevels": [
      "low",
      "medium",
      "high",
      "max"
    ]
  }
] as const;

/** The model list Claude Code 2.1.355 gave signed out: what each family alias resolves to now. */
export const CLI_SIGNED_OUT_MODELS = [
  {
    "value": "default",
    "resolvedModel": "claude-opus-5-6",
    "displayName": "Default (recommended)",
    "description": "Use the default model (currently Opus 5.6) · $4/$20 per Mtok",
    "supportsEffort": true,
    "supportedEffortLevels": [
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ],
    "supportsAdaptiveThinking": true,
    "supportsAutoMode": true,
    "supportsThinkingOff": false
  },
  {
    "value": "opus",
    "resolvedModel": "claude-opus-5-6",
    "displayName": "Opus",
    "description": "Opus 5.6 · For complex work and everyday tasks · $4/$20 per Mtok",
    "supportsEffort": true,
    "supportedEffortLevels": [
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ],
    "supportsAdaptiveThinking": true,
    "supportsAutoMode": true,
    "supportsThinkingOff": false
  },
  {
    "value": "fable",
    "resolvedModel": "claude-fable-5-2",
    "displayName": "Fable",
    "description": "Fable 5.2 · For your toughest challenges · $8/$40 per Mtok",
    "supportsEffort": true,
    "supportedEffortLevels": [
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ],
    "supportsAdaptiveThinking": true,
    "supportsFastMode": true,
    "supportsAutoMode": true,
    "supportsThinkingOff": false
  },
  {
    "value": "sonnet",
    "resolvedModel": "claude-sonnet-5-6",
    "displayName": "Sonnet",
    "description": "Sonnet 5.6 · Most efficient for simpler tasks · $2/$10 per Mtok",
    "supportsEffort": true,
    "supportedEffortLevels": [
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ],
    "supportsAdaptiveThinking": true,
    "supportsAutoMode": true,
    "supportsThinkingOff": false
  },
  {
    "value": "haiku",
    "resolvedModel": "claude-haiku-5-5",
    "displayName": "Haiku",
    "description": "Haiku 5.5 · Fastest for quick answers · $0.10/$0.50 per Mtok ($0.50/$2.50 for prompts over 100k)",
    "supportsEffort": true,
    "supportedEffortLevels": [
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ],
    "supportsAdaptiveThinking": true,
    "supportsAutoMode": true,
    "supportsThinkingOff": false
  }
] as const;

/** What a signed-in CLI puts in `initialize.account`, with placeholder values. */
export const CLI_SIGNED_IN_ACCOUNT = { email: "someone@example.test", organization: "Example", subscriptionType: "Claude Team", apiProvider: "firstParty" };

/** What a signed-out CLI puts there. */
export const CLI_SIGNED_OUT_ACCOUNT = { tokenSource: "none", apiProvider: "firstParty" };

/** `get_usage`'s `rate_limits`: a session reading, a weekly one and a per-model weekly one. */
export const CLI_RATE_LIMITS = {
  "five_hour": {
    "utilization": 29,
    "resets_at": "2026-12-21T17:10:00+00:00",
    "utilization_precise": 28.4,
    "limit_dollars": null,
    "used_dollars": null,
    "remaining_dollars": null,
    "locked_reason": null
  },
  "seven_day": {
    "utilization": 90,
    "resets_at": "2026-12-21T20:00:00+00:00",
    "utilization_precise": 89.8,
    "limit_dollars": null,
    "used_dollars": null,
    "remaining_dollars": null,
    "locked_reason": null
  },
  "limits": [
    {
      "kind": "session",
      "group": "session",
      "percent": 29,
      "resets_at": "2026-12-21T17:10:00+00:00",
      "severity": "normal",
      "is_active": false,
      "scope": null,
      "percent_precise": 28.4
    },
    {
      "kind": "weekly_all",
      "group": "weekly",
      "percent": 90,
      "resets_at": "2026-12-21T20:00:00+00:00",
      "severity": "critical",
      "is_active": true,
      "scope": null,
      "percent_precise": 89.8
    },
    {
      "kind": "weekly_scoped",
      "group": "weekly",
      "percent": 2,
      "resets_at": "2026-12-21T20:00:00+00:00",
      "severity": "normal",
      "is_active": false,
      "scope": {
        "model": {
          "display_name": "Fable",
          "id": null
        },
        "surface": null
      },
      "percent_precise": 1.5,
      "scope_key": "fable"
    }
  ]
};

/** The text `claude -p "/usage"` prints for the same account (the screen's first lines, then the part that is not read). */
export const CLI_USAGE_TEXT = [
  "You are currently using your subscription to power your Claude Code usage",
  "",
  "Current session: 29% used · 3h 48m of 5h · resets Dec 21, 5:10pm (Europe/London)",
  "Current week (all models): 90% used · day 7 of 7 · resets Dec 21, 8pm (Europe/London)",
  "Current week (Fable): 2% used · resets Dec 21, 8pm (Europe/London)",
  "",
  "What's contributing to your usage?",
  "Approximate · sessions on this machine only · shares overlap",
].join("\n");
