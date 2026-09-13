// The reference, one module per section, re-exported here as the ordered
// array the view renders. It used to sit above the component in
// views/View.tsx: 1,170 lines of content in front of the shell's 115, so a
// copy edit and a layout edit landed in the same module and conflicted in
// the same place, and nobody opened the file to review the layout.
//
// Still hand-written JSX rather than markdown or a data format, deliberately.
// The samples carry real HCL escaping (a literal `${` has to survive the
// round trip), and Callout, StatusRow and CodeBlock are components, not
// markup - a markdown pipeline would be a new dependency and would lose all
// three. What was wrong was the file, not the format.
//
// Order is the reading order, and it is the order of the table of contents:
// the view derives both from this array, so they cannot drift.

import { gettingStarted } from './getting-started'
import { applying } from './applying'
import { resourceTypes } from './resource-types'
import { requisites } from './requisites'
import { templating } from './templating'
import { targeting } from './targeting'
import { secrets } from './secrets'
import { configRepo } from './config-repo'
import { fileStore } from './file-store'
import { githubApp } from './github-app'
import { events } from './events'
import { orchestrations } from './orchestrations'
import { sshHosts } from './ssh-hosts'
import { deployment } from './deployment'
import { access } from './access'
import { statuses } from './statuses'
import { cli } from './cli'
import type { Section } from './types'

export type { Section } from './types'

export const sections: Section[] = [
  gettingStarted,
  applying,
  resourceTypes,
  requisites,
  templating,
  targeting,
  secrets,
  configRepo,
  fileStore,
  githubApp,
  events,
  orchestrations,
  sshHosts,
  deployment,
  access,
  statuses,
  cli,
]
