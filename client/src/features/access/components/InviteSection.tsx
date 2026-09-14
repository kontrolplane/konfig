import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { toast } from 'sonner'
import { Copy } from 'lucide-react'
import { api } from '@/lib/api'
import { invitationKeys } from '@/features/access/invitations'
import { copyToClipboard } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { SettingsSection } from '@/components/SettingsSection'
import { ROLES, inviteLink } from '@/features/access/roles'

// `.pipe(z.email())` rather than the deprecated `z.string().email()`: zod 4
// moved the format checks to top-level schemas. Piping rather than chaining is
// what keeps the two messages apart - the pipe's right-hand side only runs once
// min(1) has passed, so an empty box says "email is required" and a typo says
// "enter a valid email", where a single check can only say one of them.
//
// `.trim()` is not cosmetic: an address pasted out of a chat window arrives with
// a trailing space, and the invitation is keyed on the string the controlplane
// is given.
const inviteSchema = z.object({
  email: z.string().trim().min(1, 'email is required').pipe(z.email('enter a valid email')),
  role: z.enum(['member', 'admin', 'owner']),
})
type InviteValues = z.infer<typeof inviteSchema>

// Invite a person into the organisation, and hand back the link that does it.
export function InviteSection() {
  const queryClient = useQueryClient()
  const [link, setLink] = useState('')

  const inviteForm = useForm<InviteValues>({
    resolver: zodResolver(inviteSchema),
    defaultValues: { email: '', role: 'member' },
    mode: 'onTouched',
  })

  const createInvite = useMutation({
    mutationFn: (values: InviteValues) =>
      api.invitations.create({
        email: values.email,
        role: values.role,
        team_id: null,
      }),
    onSuccess: (inv) => {
      setLink(inviteLink(inv.token))
      inviteForm.reset()
      queryClient.invalidateQueries({ queryKey: invitationKeys.all })
      toast.success('invitation created')
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'invite failed'),
  })

  return (
    <SettingsSection
      title="invite"
      description="invited people join this organisation when they open the link."
    >
      <Form {...inviteForm}>
        {/* items-end, so the button sits on the baseline of the controls
            rather than being pushed there with a hand-tuned mt-6. */}
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={inviteForm.handleSubmit((values) => createInvite.mutate(values))}
        >
          <FormField
            control={inviteForm.control}
            name="email"
            render={({ field }) => (
              <FormItem className="min-w-48 flex-1">
                <FormLabel>email</FormLabel>
                <FormControl>
                  <Input type="email" placeholder="person@example.com" {...field} />
                </FormControl>
                {/* Was a loose <p> beside an Input that carried neither
                    aria-invalid nor aria-describedby: the console's only
                    field error, and a screen reader heard none of it. */}
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={inviteForm.control}
            name="role"
            render={({ field }) => (
              <FormItem className="w-32">
                <FormLabel>role</FormLabel>
                <Select value={field.value} onValueChange={field.onChange}>
                  <FormControl>
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    {ROLES.map((r) => (
                      <SelectItem key={r} value={r}>
                        {r}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormItem>
            )}
          />
          <Button
            type="submit"
            size="sm"
            disabled={createInvite.isPending}
            aria-busy={createInvite.isPending}
          >
            {createInvite.isPending ? 'inviting…' : 'invite'}
          </Button>
        </form>
      </Form>
      {link && (
        <div className="mt-3 space-y-1.5">
          <Label htmlFor="invite_link">invite link</Label>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id="invite_link"
              readOnly
              value={link}
              className="min-w-0 flex-1 font-mono text-ui"
              onFocus={(e) => e.target.select()}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label="copy the invite link"
              onClick={() => copyToClipboard(link, 'link copied')}
            >
              <Copy aria-hidden />
              copy
            </Button>
          </div>
          {/* A position, not an apology for a missing feature. konfig sends
              no email by design: an SMTP configuration is a dependency, a
              deliverability problem and a second thing to run, in exchange
              for saving one paste. What makes the handoff safe is stated
              here rather than left to be discovered - the link is a
              credential, and an operator handing one over should know what
              it can do. */}
          <p className="max-w-3xl text-ui text-muted-foreground">
            konfig sends no email. the link <strong>is</strong> the invitation: hand it over
            yourself, on whatever you already trust. it works once, expires in seven days, and
            revoking it stops it immediately.
          </p>
        </div>
      )}
    </SettingsSection>
  )
}
