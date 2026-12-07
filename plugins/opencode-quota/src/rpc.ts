import { Rpc } from "@opencode/plugin"
import { Schema } from "effect"

const Item = Schema.Struct({
  label: Schema.String,
  value: Schema.optionalKey(Schema.String),
  used: Schema.optionalKey(Schema.Finite),
  limit: Schema.optionalKey(Schema.Finite),
  unit: Schema.optionalKey(Schema.String),
  resetsAt: Schema.optionalKey(Schema.String),
})

const Selection = Schema.Struct({
  providerID: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  modelID: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
})
const standard = Schema.toStandardSchemaV1
const creationErrors = { quota_create: standard(Schema.Struct({})) }
export const QuotaRPC = Rpc.define({
  id: "opencode-quota",
  methods: {
    plan: {
      input: standard(Selection),
      errors: creationErrors,
      output: standard(Schema.Struct({ previous: Schema.Array(Schema.String), revision: Schema.String })),
    },
    start: {
      errors: creationErrors,
      input: standard(Schema.Struct({ ...Selection.fields, revision: Schema.String, confirmed: Schema.Boolean,
        variant: Schema.optionalKey(Schema.String) })),
      output: standard(Schema.Struct({ sessionID: Schema.String })),
    },
    query: {
      input: standard(Selection),
      output: Schema.toStandardSchemaV1(Schema.Struct({
        providerID: Schema.String,
        modelID: Schema.String,
        status: Schema.Literals(["ready", "unconfigured", "error"]),
        title: Schema.optionalKey(Schema.String),
        message: Schema.optionalKey(Schema.String),
        updatedAt: Schema.optionalKey(Schema.Finite),
        items: Schema.Array(Item),
      })),
    },
  },
  events: { installed: { schema: standard(Schema.Struct({ providerID: Schema.String })) } },
})
