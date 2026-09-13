import { CodeBlock } from '@/components/CodeBlock'
import { Callout } from '../components/Callout'
import type { Section } from './types'

export const secrets: Section = {
  id: 'secrets',
  title: 'secrets',
  body: (
    <>
      <p>
        a secret is a <strong>sealed value</strong>. run <code>konfig seal</code> to encrypt a
        string against the org's public key; it prints an <code>ENC[...]</code> token that is safe
        to commit. drop that token into a <code>value</code>'s <code>data</code> map like any other
        datum: there is no separate secret type.
      </p>
      <CodeBlock
        language="bash"
        code={`konfig seal --value 's3cr3t'      # or: printf s3cr3t | konfig seal`}
      />
      <CodeBlock
        code={`value "db-credentials" {
  priority = 10
  requirement {
    fact     = "env"
    operator = "equals"
    value    = "prod"
  }
  data = {
    db_host     = "db.internal"
    db_password = "ENC[BASE64_SEALED_BOX...]"
  }
}`}
      />
      <p>
        only the controlplane can open an <code>ENC[...]</code> token, and only while rendering a
        matching agent's desired state. the plaintext reaches the agent, never the browser, and is
        scrubbed from that agent's task reports and logs.
      </p>
      <p>
        a fleet whose secrets already live in something else does not have to seal them again. a{' '}
        <code>value</code> datum can instead reference the controlplane's own environment or
        filesystem, resolved at the same moment as a sealed token and scrubbed the same way:
      </p>
      <CodeBlock
        code={`value "db-credentials" {
  data = {
    # from the controlplane's environment
    db_password = "env://APP_DB_PASSWORD"
    # from a mounted secret file
    api_key     = "file:///run/secrets/api_key"
  }
}`}
      />
      <Callout variant="security">
        opening secrets requires the controlplane to run with <code>KONFIG_MASTER_KEY</code>{' '}
        (base64, 32 bytes), which encrypts each org's sealing key at rest. leave it unset and
        secrets are disabled: <code>ENC[...]</code> values are dispatched verbatim, never opened.
      </Callout>
      <Callout variant="security">
        <code>env://</code> and <code>file://</code> are closed until an operator opens them: a{' '}
        <a href="#config-repo">config repo</a> is untrusted input, so left open they would read
        anything the controlplane can. <code>SECRETS_ENV_ALLOW</code> names the variables a value
        may read (a trailing <code>*</code> makes an entry a prefix) and{' '}
        <code>SECRETS_FILE_ROOT</code> is the one directory <code>file://</code> may read inside.
        konfig's own secrets, the master key and the signing and app keys among them, are refused
        even when the allow-list would match. an unresolved reference is left in place and logged,
        never quietly blank.
      </Callout>
    </>
  ),
}
