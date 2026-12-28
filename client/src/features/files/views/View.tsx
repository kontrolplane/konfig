import { memo, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Copy, FileBracesCorner, FolderGit2, Layers, Server, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import type { Artifact, Module, Profile } from '@/lib/api/types'
import { useAuth } from '@/lib/auth'
import { isManager } from '@/lib/api/types'
import { api, isTransportError } from '@/lib/api'
import { cn, copyToClipboard } from '@/lib/utils'
import { fileKeys, filesQuery, gitSourceQuery } from '@/features/files/queries'
import { profilesQuery } from '@/features/profiles/queries'
import { modulesQuery } from '@/features/modules/queries'
import { artifactUses, type ArtifactUse } from '@/features/profiles/profiles'
import { ARTIFACTS_EMPTY, formatBytes } from '@/features/files/artifacts'
import { useDebouncedValueWithStatus } from '@/hooks/use-debounced-value'
import { PageHeader } from '@/components/PageHeader'
import { DateTooltip } from '@/components/DateTooltip'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { FlowPanel, type FlowStage } from '@/components/Flow'
import { ListBody, ListCard, ListSearch } from '@/components/List'
import { HintTooltip } from '@/components/HintTooltip'
import { subtextClass } from '@/components/typography'
import { Button } from '@/components/ui/button'
import { Table, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

// Columns before the delete action, which is a manager-only sixth.
const COLUMNS = 5

// Enough hex to tell two artifacts apart at a glance. The whole digest is in
// the hint and in the sr-only copy beside it, which is what an operator
// comparing against the hash an agent reported is actually reading - a
// deterministic prefix was chosen over letting the column truncate at whatever
// width was left over, because the old version's cut-off moved with the longest
// name in the store and two rows could show different amounts of the same-
// length value.
const HASH_PREVIEW = 12

// Stable empty lists. `profiles ?? []` inside the component builds a fresh
// array on every render, which is a new identity in the memo's dependencies
// below - so the whole reference scan re-ran on every keystroke of the search
// box, which is the one thing the memo exists to stop.
const NO_FILES: Artifact[] = []
const NO_PROFILES: Profile[] = []
const NO_MODULES: Module[] = []

// A git source owns files/ once it is set: the sync prunes any artifact the
// repo does not carry, so the controlplane refuses a delete here (409) rather
// than accepting one the next sync silently undoes. Offering the button and
// reporting the refusal would be a worse way to say the same thing, so the
// column goes, exactly as the profile pages dropped theirs.
//
// Which config actually pulls each artifact: a `file` resource references one
// as konfig://<name>, so the documents name their own dependencies.
export function View() {
  const { account } = useAuth()
  const manager = isManager(account?.role)
  const queryClient = useQueryClient()
  const [search, setSearch] = useState('')
  // Debounced, and not because of a request: this page filters the list it
  // already holds, so nothing is keyed on the text and there is no key switch
  // for `placeholderData` to bridge (features/profiles/queries.ts says the same
  // thing about the list this page borrows). What the pause buys is the table.
  // Every row draws three Radix tooltip triggers, and re-filtering re-renders
  // all of them; the memo below keeps the reference *scan* off the keystroke
  // path, but nothing keeps the render off it. The input itself is not
  // debounced, so typing stays immediate.
  const [query, filtering] = useDebouncedValueWithStatus(search.trim().toLowerCase(), 300)

  // `isPending`, not `isLoading`. v5's `isLoading` is `isPending && isFetching`,
  // so a first load that is paused - an offline browser, a retry inside its
  // backoff - reports false with no data at all, and the page walks past its own
  // skeleton into the empty reading.
  const { data: files, isPending, isError, refetch, isFetching, isSuccess } = useQuery(filesQuery())
  const { data: gitSource } = useQuery(gitSourceQuery())
  const gitManaged = !!gitSource?.repo
  const profileList = useQuery(profilesQuery())
  const moduleList = useQuery(modulesQuery())
  const usesKnown = profileList.isSuccess && moduleList.isSuccess
  const usesFailed = profileList.isError || moduleList.isError

  const remove = useMutation({
    mutationFn: (n: string) => api.files.remove(n),
    onSuccess: (_result, name) => {
      // By prefix, off the key factory. A key assembled inline here compiles,
      // renders, and silently stops refreshing the table it was meant to.
      queryClient.invalidateQueries({ queryKey: fileKeys.all })
      // Named, because the toast outlives the dialog it was raised from: on a
      // page of forty rows "artifact deleted" does not say which one went.
      toast.success(`${name} deleted`)
    },
    // The api message verbatim, which is what §7 asks for: lib/api already
    // replaces a 5xx body with a generic line and keeps a 4xx meaningful - a
    // git-managed store refuses a delete with 409 and explains itself - so
    // re-wording it here could only lose the one sentence worth reading.
    //
    // What is added is what the failure means for the artifact, because that is
    // the question the operator has and the message cannot answer. A transport
    // failure never left the browser, so the store is certainly untouched;
    // anything else got as far as the controlplane, and whether the delete
    // landed before it failed is not something this page knows.
    onError: (error, name) => {
      const detail = error instanceof Error ? error.message : 'the controlplane refused the delete.'
      toast.error(
        isTransportError(error)
          ? `${name} was not deleted. ${detail}`
          : `${name} may not have been deleted. ${detail}`,
      )
    },
  })

  const canDelete = manager && !gitManaged
  const columns = canDelete ? COLUMNS + 1 : COLUMNS
  const all = files ?? NO_FILES
  const profiles = profileList.data ?? NO_PROFILES
  const modules = moduleList.data ?? NO_MODULES
  // Memoised on the debounced query and the list, not recomputed per render:
  // the view re-renders on every keystroke of the search box, and a fresh
  // `shown` array there is a pass over the whole store - lowercasing every name
  // - for a filter whose input has not changed yet.
  const shown = useMemo(
    () => (query === '' ? all : all.filter((f) => f.name.toLowerCase().includes(query))),
    [all, query],
  )
  const total = useMemo(() => all.reduce((sum, f) => sum + f.size, 0), [all])

  // What references each artifact, computed once per list rather than once per
  // row per render: artifactUses scans every profile and every module document
  // for `konfig://<name>`, so doing it inline was the whole config repo read
  // once per row and again on every keystroke.
  //
  // `null` rather than an empty map when either read has not succeeded, and the
  // distinction is the point of §1 on this page: "referenced by 0 profiles"
  // shown because the profiles query failed is the reading that green-lights a
  // deletion which breaks a converge on every host using it. A map of empty
  // lists would say exactly that, in the same shape as the truth.
  const uses = useMemo(() => {
    if (!usesKnown) return null
    return new Map<string, ArtifactUse[]>(
      all.map((file) => [file.id, artifactUses(file.name, profiles, modules)]),
    )
  }, [usesKnown, all, profiles, modules])

  // The first-run panel with its next step attached. ARTIFACTS_EMPTY stays the
  // page's copy (features/list-failure.test.tsx and files.test.tsx assert
  // against it, not against a re-typed string); what is added is the link to
  // the one page that can fill the store, because "sync a git source" with no
  // way to get to one left the operator to find the sidebar entry themselves.
  // Memoised on the one input that changes it, so the empty row does not get a
  // fresh element on every keystroke of the search box.
  const empty = useMemo(
    () => ({
      ...ARTIFACTS_EMPTY,
      hint: (
        <>
          {ARTIFACTS_EMPTY.hint}{' '}
          <Link to="/source" className="focus-ring prose-link rounded-sm">
            {gitManaged ? 'open the git source' : 'connect a git source'}
          </Link>
        </>
      ),
    }),
    [gitManaged],
  )

  // Where an artifact comes from depends on whether a repo is linked, so the
  // first stage says which of the two this organisation is actually doing rather
  // than listing both and leaving the operator to work it out.
  const fileStages: FlowStage[] = [
    gitManaged
      ? {
          label: "the repo's files/ directory",
          hint: 'added by commit',
          icon: FolderGit2,
          to: '/source',
        }
      : { label: 'an upload', hint: 'cli or console', icon: FolderGit2, to: '/source' },
    { label: 'the artifact', hint: 'konfig://<name>', icon: FileBracesCorner, subject: true },
    { label: 'a file resource', hint: 'source = konfig://<name>', icon: Layers, to: '/profiles' },
    { label: 'matching agents', hint: 'fetch and write it', icon: Server, to: '/agents' },
  ]

  return (
    <div>
      <PageHeader
        title="files"
        count={all.length}
        description={
          <>
            artifacts a <code className="text-ui">file</code> resource references with{' '}
            <code className="text-ui">source = "konfig://&lt;name&gt;"</code>.{' '}
            {gitManaged ? (
              <>
                managed as code in your git source: the sync adds what the repo's{' '}
                <code className="text-ui">files/</code> directory carries and prunes what it does
                not, so an artifact is added and removed by commit.
              </>
            ) : (
              <>
                filled by a git source sync from the repo's <code className="text-ui">files/</code>{' '}
                directory.
              </>
            )}
          </>
        }
      />

      {/* The artifact store is the one configuration object that is not itself
          config: it holds bytes a resource points at. The chain is what says so,
          because a table of names and sizes gives an operator no way to tell how
          an artifact reaches a host - or that it never does unless some file
          resource names it.

          `label` is that sentence again, as the ordered list's accessible name:
          without it the diagram carrying the whole mechanism announces as
          "list, 4 items", which is true and useless. */}
      <FlowPanel
        stages={fileStages}
        label="how an artifact reaches a host"
        docs="file-store"
        className="mb-6"
      >
        an artifact is inert until a <code className="text-ui">file</code> resource names it: the
        store is addressed by name, not by path, so the same artifact can back a file on every host
        in the fleet. the agent fetches it on converge and writes it with the mode and ownership the
        resource asks for.
      </FlowPanel>

      {/* Rendered while the list is still loading as well as once it has
          arrived: gated on `all.length` alone, the bar appeared with the data
          and pushed the whole card down a row on first paint. Still hidden for
          a store that is genuinely empty or failed, where there is nothing to
          search. */}
      {(isPending || all.length > 0) && (
        <ListSearch value={search} onChange={setSearch} placeholder="search artifacts by name">
          {/* The pause between the last keystroke and the table catching up,
              said out loud. Not "loading": nothing is being fetched, and the
              rows on screen are the previous filter's. */}
          {filtering && (
            <span role="status" className={cn(subtextClass, 'shrink-0')}>
              filtering…
            </span>
          )}
          {/* Gated on isSuccess, not on the reduce: `total` is 0 for a store
              that has not answered yet and for one that failed, and "0 B
              stored" is a claim about the store rather than an admission that
              the console has not been told.

              data-verbatim: the console lowercases its chrome, which turned the
              byte units into "1.5 kb". A unit is not chrome. */}
          {isSuccess && (
            <span
              data-verbatim
              className={cn(subtextClass, 'shrink-0 whitespace-nowrap tabular-nums sm:ml-2')}
            >
              {formatBytes(total)} stored
            </span>
          )}
        </ListSearch>
      )}

      <ListCard>
        <Table>
          <TableHeader>
            <TableRow className="border-b border-border hover:bg-transparent">
              <TableHead>name</TableHead>
              <TableHead>hash</TableHead>
              <TableHead className="text-right">size</TableHead>
              <TableHead className="text-right">used by</TableHead>
              <TableHead>added</TableHead>
              {/* The delete column holds an action, not data, so it stays out of
                  the row's spoken columns rather than announcing a blank header. */}
              {canDelete && <TableHead aria-hidden className="w-10" />}
            </TableRow>
          </TableHeader>
          {/* ListBody rather than the four conditions this page used to spell
              out above its rows. Two of them were wrong: `isError` carried no
              pending guard, so the error row and the skeleton were one query
              config away from rendering together, and the whole branch keyed on
              `isLoading`. The order of those conditions is the contract
              features/list-failure.test.tsx exists to hold - a failed fetch
              reaching the empty branch tells an operator to re-sync a git
              source that is fine - and it is now written once in List.tsx
              rather than once here. It also owns the aria-busy on the element
              whose content is being swapped, which this page did not carry. */}
          <ListBody
            state={{ isPending, isError, refetch, isFetching }}
            rows={shown.length}
            filtered={query !== ''}
            colSpan={columns}
            subject="artifacts"
            empty={empty}
          >
            {shown.map((file) => (
              // undefined = the console has not been told; [] = nothing
              // references it. See the memo above for why those are not the
              // same answer.
              <ArtifactRow
                key={file.id}
                file={file}
                fileUses={uses?.get(file.id)}
                usesFailed={usesFailed}
                canDelete={canDelete}
                deleting={remove.isPending}
                // mutateAsync is the observer's own bound method, so it keeps
                // one identity across renders and does not defeat the row memo.
                onDelete={remove.mutateAsync}
              />
            ))}
          </ListBody>
        </Table>
      </ListCard>
    </div>
  )
}

// One artifact's row, memoised.
//
// The search box's own state lives in the view, so every keystroke re-renders
// the view - and with the rows written inline that was every row and its three
// tooltip triggers, on every character, even though the debounce means the
// filter itself has not moved yet. Pulled out behind `memo`, a row re-renders
// only when something it shows changes: its artifact, what references it, or
// whether a delete is in flight. Each prop is either a primitive, an object
// held by the query cache, or an entry of the `uses` memo, so none of them
// changes identity on a render that changed nothing.
const ArtifactRow = memo(function ArtifactRow({
  file,
  fileUses,
  usesFailed,
  canDelete,
  deleting,
  onDelete,
}: {
  file: Artifact
  fileUses: ArtifactUse[] | undefined
  usesFailed: boolean
  canDelete: boolean
  deleting: boolean
  onDelete: (name: string) => Promise<unknown>
}) {
  return (
    <TableRow>
      {/* The name is also the artifact's path inside the repo's
          files/ directory, and it is the column an operator scans
          and searches, so it takes the table's spare width: `w-full`
          hands the leftover to this column in auto table layout.
          RowFill sat on the hash instead, which gave that width to
          the one column of fixed length - 64 characters of hex
          nobody reads whole - and left the column of unbounded
          length at content width.

          Not RowFill, and the narrow render is what settled it.
          RowFill is `w-full max-w-0` on the cell with `truncate`
          inside, so the column gives up all of its width and the
          name came out as `etc/traef…`, `etc/syst…`, `usr/local…` -
          eight characters, indistinguishable from each other - in a
          560px container. A `min-w-48` floor does not rescue it,
          because everything a caller passes RowFill lands *inside*
          the `max-w-0` cell: rendered, the 12rem inner div simply
          overflowed the ~7rem column and painted the path straight
          over the hash beside it, and moving the floor one level
          deeper only traded that for a hard clip with the ellipsis
          itself cut off. A floor has to be on the cell, which means
          not going through RowFill (an optional floor belongs in it;
          components/List.tsx is another audit's file).

          So the fill cell wraps instead of truncating, which is what
          §4 asks for on a structured identifier: break-words keeps
          min-content at the longest path segment, so the column
          claims a real share and the whole name is on screen at
          every width - no hover, and nothing to be indistinguishable
          from. whitespace-normal because ui/table's TableCell is
          `whitespace-nowrap`, which is also what used to make this
          cell ask for max-content. The values and modules lists
          treat their own name columns the same way. */}
      <TableCell className="w-full min-w-48 whitespace-normal break-words font-medium">
        {file.name}
      </TableCell>
      {/* A sha256 is 64 characters, so the row shows a prefix and
          keeps the whole digest in the hint - for comparing against
          what the agent reports. HintTooltip rather than the native
          `title` this cell used to carry: `title` waits out a
          browser-owned delay, cannot be reached from the keyboard
          at all, and ignores the console's tooltip preference,
          which is the one preference that would otherwise hide the
          only copy of the value. */}
      <TableCell className="whitespace-nowrap">
        {/* The copy button beside it, because the next thing done with a
            digest is pasting it next to `sha256sum` output on a host, and a
            tooltip's text cannot be selected. Muted until hovered or focused,
            so a column of them does not compete with the hashes; aria-label
            names the artifact, since forty "copy" buttons in a row are
            otherwise indistinguishable to a screen reader. */}
        <span className="inline-flex items-center gap-1.5">
          <HintTooltip
            hint={<span className="break-all font-mono text-ui">{file.hash}</span>}
            className={cn(subtextClass, 'font-mono')}
          >
            {file.hash.slice(0, HASH_PREVIEW)}…
          </HintTooltip>
          <button
            type="button"
            onClick={() => copyToClipboard(file.hash, `sha256 of ${file.name} copied`)}
            aria-label={`copy the sha256 of ${file.name}`}
            className="focus-ring shrink-0 rounded-sm p-0.5 text-muted-foreground transition-colors hover:text-foreground"
          >
            <Copy aria-hidden className="size-3" />
          </button>
        </span>
      </TableCell>
      <TableCell data-verbatim className="text-right tabular-nums text-muted-foreground">
        {formatBytes(file.size)}
      </TableCell>
      {/* An artifact nothing references is a leftover; one referenced
        by config that no longer exists would fail a sync. */}
      <TableCell className="text-right tabular-nums text-muted-foreground">
        {/* HintTooltip rather than a focusable span: the count's whole
            meaning lived in the tooltip, and a reader who has tooltips
            switched off (ui/tooltip.tsx honours that) was left tabbing
            onto something announced as a bare "0". The hint is sr-only
            text as well, so it survives the preference.

            Three facts, three readings. The profiles or modules read
            failed, so this is unknowable; it has not arrived yet; or
            nothing references the artifact. The first two both used
            to render the same dash, which made a controlplane that
            had stopped answering look like one that had not answered
            yet - and on this page the difference decides whether a
            delete is safe. */}
        {usesFailed ? (
          <HintTooltip
            hint="the profiles and modules could not be loaded, so what references this artifact is unknown"
            className="text-muted-foreground/60"
          >
            ?
          </HintTooltip>
        ) : fileUses === undefined ? (
          <span className="text-muted-foreground/40">—</span>
        ) : fileUses.length === 0 ? (
          <HintTooltip
            hint={`no profile or module references konfig://${file.name}`}
            className="text-foreground/70"
          >
            0
          </HintTooltip>
        ) : (
          <HintTooltip
            hint={`referenced by ${fileUses.map((use) => `${use.kind} ${use.name}`).join(', ')}`}
          >
            {fileUses.length}
          </HintTooltip>
        )}
      </TableCell>
      <TableCell className="text-muted-foreground">
        <DateTooltip date={file.created_at} />
      </TableCell>
      {canDelete && (
        <TableCell className="text-right">
          {/* A git sync prunes the store to what the repo holds, so
              deleting here is a real loss until the next sync restores
              it: the destructive variant says so up front rather than
              only on hover.

              disabled + aria-busy while a delete is in flight, and
              it is the mutation's flag rather than a per-row one on
              purpose: `remove` is one mutation shared by every row,
              so the second click that would delete twice is as
              likely to land on a different trash can as on the same
              one. ConfirmDialog's own confirm button carries the
              same pair for the click inside the dialog. */}
          <ConfirmDialog
            trigger={
              <Button
                size="icon-sm"
                variant="destructive"
                disabled={deleting}
                aria-busy={deleting}
                aria-label={`delete ${file.name}`}
              >
                <Trash2 aria-hidden />
              </Button>
            }
            // Names the artifact, not just the verb: "delete
            // artifact" in a store of forty is not a question an
            // operator can answer. DialogTitle carries
            // data-verbatim, so the name keeps its own casing
            // inside a selector index.css lowercases.
            title={`delete ${file.name}`}
            description={
              <>
                permanently delete <code>{file.name}</code> from the file store?{' '}
                {/* What currently references it, which is the fact
                    that decides whether this is safe: an artifact a
                    live profile pulls is one every matching host
                    fails to converge without. Said here rather than
                    only in the table's "used by" column, because
                    the dialog is the last thing read before the
                    click and the column is behind it. The unknown
                    case says so instead of borrowing the wording of
                    the safe one. */}
                {fileUses === undefined ? (
                  <>
                    what references it is unknown: the console{' '}
                    {usesFailed ? 'could not read' : 'has not yet read'} the profiles and modules.
                  </>
                ) : fileUses.length === 0 ? (
                  <>
                    no profile or module references <code>konfig://{file.name}</code> today, so
                    nothing in the fleet should notice.
                  </>
                ) : (
                  <>
                    <code>konfig://{file.name}</code> is referenced by{' '}
                    {fileUses.map((use) => `${use.kind} ${use.name}`).join(', ')} - every agent
                    those apply to will fail to converge until it is restored.
                  </>
                )}
              </>
            }
            confirmLabel="delete"
            pendingLabel="deleting"
            onConfirm={() => onDelete(file.name)}
          />
        </TableCell>
      )}
    </TableRow>
  )
})
