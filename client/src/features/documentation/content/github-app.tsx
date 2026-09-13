import { CodeBlock } from '@/components/CodeBlock'
import { Callout } from '../components/Callout'
import type { Section } from './types'

export const githubApp: Section = {
  id: 'github-app',
  title: 'private repositories (github app)',
  body: (
    <>
      <p>
        a public repo clones anonymously; a <strong>private</strong> repo needs credentials. the
        controlplane authenticates as a <strong>github app</strong>: it signs a short-lived jwt with
        the app key, exchanges it for an installation token scoped to the repos you grant, and
        clones with that. the token is fetched per sync and never stored. set the app up once:
      </p>
      <ul>
        <li>
          <strong>create the app</strong> at github → settings → developer settings → github apps →
          new github app. set the <strong>homepage url</strong> to your controlplane.
        </li>
        <li>
          set the <strong>setup url</strong> (under "post installation") to{' '}
          <code>&lt;controlplane&gt;/git-source/github/setup</code> and tick{' '}
          <strong>redirect on update</strong>. leave the oauth callback url and the webhook empty;
          konfig uses installation tokens, not user auth.
        </li>
        <li>
          under <strong>repository permissions</strong>, grant <strong>contents: read-only</strong>{' '}
          (all a clone needs).
        </li>
        <li>
          <strong>generate a private key</strong> and download the <code>.pem</code>.
        </li>
      </ul>
      <p>configure the controlplane with the app id and the key:</p>
      <CodeBlock
        language="bash"
        code={`GITHUB_APP_ID=123456
GITHUB_APP_PRIVATE_KEY="$(cat acme-konfig.private-key.pem)"`}
      />
      <p>
        then, on the source page: point the git source at your private repo, click{' '}
        <strong>connect a github app</strong>, and install it on the org and repos you want. github
        returns you to konfig and every sync clones privately from then on.
      </p>
      <Callout>
        this app is separate from the github login used to sign in to konfig. it grants the
        controlplane read access to clone, nothing more, and needs no oauth callback or webhook.
      </Callout>
    </>
  ),
}
