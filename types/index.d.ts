/** A document saved in Refold, as the call that saved it names it. */
export type DocumentRef =
  | { kind: 'plan'; server: string; workflowId: string; title: string }
  | { kind: 'mapping'; server: string; policyId: string; title: string }
  | { kind: 'report'; server: string; workflowId: string; reportId: string; title: string }
  | { kind: 'file'; server: string; path: string; target: string; title: string }
  | { kind: 'map'; server: string; path: string; target: string; title: string }

/** What the side panel shows. */
export type Shown = {
  ref: DocumentRef
  status: 'loading' | 'ready' | 'failed'
  /** One line under the title: the plan's version and whether it is approved. */
  note: string
  /** The saved document as Markdown, or what went wrong. */
  text: string
}

declare module 'claude-code' {
  interface PluginState {
    'refold-test': { shown: Shaped<Shown | null> }
  }
}
