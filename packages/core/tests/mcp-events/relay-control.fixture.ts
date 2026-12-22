// Matching rules: pinned source below. Limits: adapters#349 / relay-control#604 ruling, including recordRef URL follow-up.
export const RELAY_CONTROL_FIXTURE = {
  "source": "AgentWorkforce/relay-control@2e1426f8d36e7e4cb9139af32fc2a55f4150b51d",
  "events": {
    "github.branch": {
      "providerId": "github",
      "filters": [
        {
          "argument": "repo",
          "fields": [
            "repo"
          ],
          "normalize": [
            "lowercase"
          ],
          "required": true
        },
        {
          "argument": "branch",
          "fields": [
            "branch"
          ]
        },
        {
          "argument": "branchPrefix",
          "fields": [
            "branch"
          ],
          "match": "prefix"
        },
        {
          "argument": "actions",
          "fields": [
            "action"
          ],
          "default": [
            "created"
          ]
        }
      ]
    },
    "github.issue": {
      "providerId": "github",
      "filters": [
        {
          "argument": "repo",
          "fields": [
            "repo"
          ],
          "normalize": [
            "lowercase"
          ],
          "required": true
        },
        {
          "argument": "issueNumber",
          "fields": [
            "issueNumber"
          ]
        },
        {
          "argument": "actions",
          "fields": [
            "action"
          ]
        },
        {
          "argument": "labels",
          "fields": [
            "labels",
            "label"
          ],
          "mode": "any",
          "normalize": [
            "lowercase"
          ]
        }
      ]
    },
    "github.pull_request": {
      "providerId": "github",
      "filters": [
        {
          "argument": "repo",
          "fields": [
            "repo"
          ],
          "normalize": [
            "lowercase"
          ],
          "required": true
        },
        {
          "argument": "pullNumber",
          "fields": [
            "pullNumber"
          ]
        },
        {
          "argument": "events",
          "fields": [
            "event"
          ]
        },
        {
          "argument": "actions",
          "fields": [
            "action"
          ],
          "aliases": {
            "merged": [
              "closed"
            ]
          }
        }
      ]
    },
    "slack.message.created": {
      "providerId": "slack",
      "filters": [
        {
          "argument": "channel",
          "resolved": "channelId",
          "fields": [
            "channel"
          ],
          "normalize": [
            "trim",
            "strip-hash",
            "lowercase"
          ],
          "required": true
        },
        {
          "argument": "mention",
          "fields": [
            "mention"
          ]
        },
        {
          "argument": "connectionId",
          "fields": [
            "connectionId"
          ]
        }
      ],
      "upgradable": [
        "mention"
      ]
    }
  },
  "limits": {
    "fieldKeys": 32,
    "fieldsBytes": 8192,
    "stringBytes": 1024,
    "listItems": 128,
    "listItemBytes": 256,
    "detailBytes": 65536,
    "recordRefUrlChars": 4096,
    "jsonDepth": 64
  }
} as const;
