import { Link } from '@tanstack/react-router'

import type { LegalDoc } from '../LegalDocument'

// Source copy for the privacy policy. Split out of the combined content.tsx so
// the two public routes no longer share one lazy chunk; see content/terms.tsx
// for the full note.
//
// It is NOT legal advice. konfig is self-hostable, so operator-specific values
// are left as bracketed [placeholders] - the operator and their counsel must
// fill these in and review the whole text before relying on it.

export const privacyDoc: LegalDoc = {
  title: 'privacy policy',
  effectiveDate: 'placeholder - set on launch',
  // The cross-link below is a <Link>, not an <a href>, for the reason spelled
  // out over the matching link in content/terms.tsx.
  intro: (
    <p>
      this privacy policy explains how <strong>konfig</strong> (<strong>"konfig"</strong>,{' '}
      <strong>"we"</strong>, <strong>"us"</strong>) collects, uses, shares, and protects personal
      data when you use the konfig configuration-management and remote-execution service, and the
      rights you have. it applies alongside our <Link to="/legal/terms">terms of service</Link>.
    </p>
  ),
  sections: [
    {
      id: 'controller',
      title: '1. who we are (controller)',
      body: (
        <p>
          for the purposes of the eu and uk general data protection regulations (
          <strong>"gdpr"</strong>), the data controller is{' '}
          <strong>[operator legal entity, address]</strong>. where required, our eu/uk
          representative and data protection officer can be reached at{' '}
          <strong>[dpo / representative contact]</strong>. where we process personal data on your
          behalf as part of managing your hosts, we may act as a <strong>processor</strong> and you
          as the controller; in that case a separate data processing agreement may apply.
        </p>
      ),
    },
    {
      id: 'data-we-collect',
      title: '2. data we collect',
      body: (
        <ul>
          <li>
            <strong>account data</strong> from github when you sign in, such as your username,
            profile, and email address, used to identify you and establish your organisation;
          </li>
          <li>
            <strong>configuration and host data</strong> you provide or your agents report -
            configuration documents, facts (such as hostname, os, and arch), values, files, and
            command output - to converge and manage your hosts;
          </li>
          <li>
            <strong>operational and log data</strong>, such as agent status, task and job history,
            api requests, ip address, device/browser information, and timestamps, used to operate
            and secure the service;
          </li>
          <li>
            <strong>communications</strong> you send us, such as support requests.
          </li>
        </ul>
      ),
    },
    {
      id: 'cookies',
      title: '3. cookies & local storage',
      body: (
        <p>
          we use a strictly necessary authentication cookie to keep you signed in (a json web token
          in the <code>authorization</code> cookie) and may use local storage for preferences. these
          are essential to provide the service; we do not use them for advertising. you can clear
          them through your browser, but the service may not function without the authentication
          cookie.
        </p>
      ),
    },
    {
      id: 'how-we-use',
      title: '4. how we use data & legal bases',
      body: (
        <>
          <p>
            we use personal data to operate, secure, maintain, and improve the service; to
            authenticate you; to converge and manage your hosts; to communicate with you; to prevent
            abuse and fraud; and to comply with legal obligations. under the gdpr, our legal bases
            are:
          </p>
          <ul>
            <li>
              <strong>performance of a contract</strong> - to provide the service you request;
            </li>
            <li>
              <strong>legitimate interests</strong> - to secure, maintain, and improve the service,
              balanced against your rights;
            </li>
            <li>
              <strong>legal obligation</strong> - to comply with applicable law; and
            </li>
            <li>
              <strong>consent</strong> - where we ask for it, which you may withdraw at any time.
            </li>
          </ul>
        </>
      ),
    },
    {
      id: 'credentials',
      title: '5. credentials & security',
      body: (
        <p>
          credentials such as agent enrolment tokens and api tokens are stored{' '}
          <strong>encrypted at rest</strong> and decrypted only when needed to operate the service.
          we apply technical and organisational measures appropriate to the risk, including access
          controls and encryption. no system is perfectly secure; treat any token you hold like a
          password, as it grants the ability to manage your hosts.
        </p>
      ),
    },
    {
      id: 'sharing',
      title: '6. how we share data',
      body: (
        <>
          <p>we do not sell your personal data. we share data only:</p>
          <ul>
            <li>
              with <strong>sub-processors</strong> (such as our hosting and infrastructure
              providers) strictly as needed to operate and run the service;
            </li>
            <li>
              with <strong>github</strong>, to authenticate you;
            </li>
            <li>
              with professional advisors, or in connection with a merger, acquisition, or asset sale
              (subject to this policy); and
            </li>
            <li>
              when required by law, legal process, or to protect rights, safety, and the integrity
              of the service.
            </li>
          </ul>
          <p>
            a current list of sub-processors is available on request at{' '}
            <strong>[contact email]</strong>.
          </p>
        </>
      ),
    },
    {
      id: 'transfers',
      title: '7. international data transfers',
      body: (
        <p>
          your data may be processed in countries other than your own, including where we and our
          sub-processors operate. where we transfer personal data out of the eea, the uk, or
          switzerland to a country without an adequacy decision, we rely on appropriate safeguards
          such as the european commission's <strong>standard contractual clauses</strong> (and the
          uk international data transfer addendum), together with supplementary measures where
          needed. you may request a copy of the relevant safeguards at{' '}
          <strong>[contact email]</strong>.
        </p>
      ),
    },
    {
      id: 'retention',
      title: '8. data retention',
      body: (
        <p>
          we retain personal data for as long as your account is active and as needed to provide the
          service, then for the period required to comply with legal obligations, resolve disputes,
          and enforce agreements. when an agent is deregistered its state and credentials are
          removed; when an account is closed, associated personal data is deleted or anonymised
          within a reasonable period unless retention is legally required.
        </p>
      ),
    },
    {
      id: 'rights-eea',
      title: '9. your rights (eea, uk & switzerland)',
      body: (
        <>
          <p>
            subject to applicable law, you have the right to access, rectify, erase, restrict, or
            object to processing of your personal data, the right to data portability, and the right
            to withdraw consent. you may also lodge a complaint with your local supervisory
            authority (for example, your national data protection authority in the eea, or the ico
            in the uk).
          </p>
          <p>
            to exercise these rights, contact us at <strong>[contact email]</strong>. we will
            respond within the time required by law.
          </p>
        </>
      ),
    },
    {
      id: 'rights-us',
      title: '10. your rights (california & other us states)',
      body: (
        <p>
          if you are a resident of california, the ccpa/cpra gives you rights to know, access,
          correct, and delete personal information, and to opt out of its "sale" or "sharing" - we
          do not sell or share personal information as those terms are defined. residents of other
          us states with comprehensive privacy laws (such as virginia, colorado, connecticut, and
          utah) have comparable rights. we will not discriminate against you for exercising any of
          these rights. submit requests to <strong>[contact email]</strong>; we may need to verify
          your identity.
        </p>
      ),
    },
    {
      id: 'automated',
      title: '11. automated decision-making',
      body: (
        <p>
          we do not use your personal data for automated decision-making that produces legal or
          similarly significant effects about you, or for profiling for such purposes.
        </p>
      ),
    },
    {
      id: 'children',
      title: '12. children',
      body: (
        <p>
          the service is not directed to children and we do not knowingly collect personal data from
          anyone under 16. if you believe a child has provided us personal data, contact us and we
          will delete it.
        </p>
      ),
    },
    {
      id: 'changes-privacy',
      title: '13. changes to this policy',
      body: (
        <p>
          we may update this policy from time to time. we will post the updated policy with a new
          effective date and, where required, provide additional notice. your continued use of the
          service after changes take effect constitutes acceptance of the updated policy.
        </p>
      ),
    },
    {
      id: 'contact-privacy',
      title: '14. contact',
      body: (
        <p>
          for questions about this policy or to exercise your rights, contact{' '}
          <strong>konfig</strong> at <strong>[contact email / address]</strong>, or our data
          protection officer at <strong>[dpo contact]</strong>.
        </p>
      ),
    },
  ],
}
