import { Link } from '@tanstack/react-router'

import type { LegalDoc } from '../LegalDocument'

// Source copy for the terms of service, in the in-app and public legal pages.
// This lived with the privacy policy in one 641-line content.tsx, which both
// public routes lazy-loaded through a shared views/public.tsx - so opening
// /legal/terms downloaded the privacy policy too, exactly the cost the route
// comments claimed the split avoided. One module per document means each public
// route's chunk carries only the document it renders.
//
// This is a comprehensive placeholder draft grounded in what konfig actually
// does (github oauth, declarative configuration management and remote execution
// across a fleet of managed hosts) and written to cover the usual jurisdiction
// questions (governing law, dispute resolution, gdpr/uk/eea, ccpa/cpra,
// international transfers, export controls).
//
// It is NOT legal advice. konfig is self-hostable, so operator-specific values
// are left as bracketed [placeholders] - the operator and their counsel must
// fill these in and review the whole text before relying on it.

export const termsDoc: LegalDoc = {
  title: 'terms of service',
  effectiveDate: 'placeholder - set on launch',
  intro: (
    <>
      <p>
        these terms of service (the <strong>"terms"</strong>) form a binding agreement between you
        and <strong>konfig</strong> (<strong>"konfig"</strong>, <strong>"we"</strong>,{' '}
        <strong>"us"</strong>, or <strong>"our"</strong>) governing your access to and use of the
        konfig configuration-management and remote-execution platform and related websites, apis,
        and software (collectively, the <strong>"service"</strong>).
      </p>
      {/* <Link>, not <a href="/legal/privacy">: the in-app /legal page renders
          both documents on one scroll behind the shell, so the raw anchor
          hard-navigated a signed-in reader out of the app onto the standalone
          pre-auth page, whose only exit used to be "back to sign in". */}
      <p>
        by signing in, accessing, or using the service, you agree to be bound by these terms and by
        our <Link to="/legal/privacy">privacy policy</Link>, which is incorporated by reference. if
        you do not agree, do not use the service. if you use the service on behalf of an
        organisation, you represent that you are authorised to bind that organisation, and{' '}
        <strong>"you"</strong> refers to that organisation.
      </p>
    </>
  ),
  sections: [
    {
      id: 'eligibility',
      title: '1. eligibility & acceptance',
      body: (
        <p>
          you must be at least the age of majority in your jurisdiction (and in any event at least
          16 years old) and capable of forming a binding contract to use the service. by using the
          service you represent that you meet these requirements and that you are not barred from
          using it under the laws of any applicable jurisdiction.
        </p>
      ),
    },
    {
      id: 'definitions',
      title: '2. definitions',
      body: (
        <ul>
          <li>
            <strong>"account"</strong> - your authenticated identity, established through github
            oauth.
          </li>
          <li>
            <strong>"organisation"</strong> - the tenant to which your account belongs;{' '}
            <strong>"teams"</strong> are groups within it that gate access to agents.
          </li>
          <li>
            <strong>"agent"</strong> - the konfig agent software running on a managed host, which
            registers with the service, converges declarative configuration, and runs commands you
            dispatch.
          </li>
          <li>
            <strong>"host"</strong> - a machine you own or operate on which you install and run an
            agent.
          </li>
          <li>
            <strong>"your content"</strong> - configuration documents, facts, values, files, and
            commands you submit to or run through the service on your hosts.
          </li>
        </ul>
      ),
    },
    {
      id: 'accounts',
      title: '3. accounts & access',
      body: (
        <>
          <p>
            you authenticate using github. you are responsible for all activity under your account,
            for maintaining the security of your github credentials, and for the access you grant to
            members of your organisation and teams. notify us promptly of any unauthorised use.
          </p>
          <p>
            within an organisation, roles (owner, admin, member) determine what members may see and
            do. you are responsible for assigning roles appropriately and for the actions of your
            members.
          </p>
        </>
      ),
    },
    {
      id: 'license',
      title: '4. license & service',
      body: (
        <p>
          subject to these terms, we grant you a limited, non-exclusive, non-transferable, revocable
          right to access and use the service for your internal business purposes. we may modify,
          suspend, or discontinue any part of the service at any time. all rights not expressly
          granted are reserved.
        </p>
      ),
    },
    {
      id: 'acceptable-use',
      title: '5. acceptable use',
      body: (
        <>
          <p>you agree not to, and not to permit any third party to:</p>
          <ul>
            <li>use the service for any unlawful, infringing, or harmful purpose;</li>
            <li>
              disrupt, overload, or attempt to gain unauthorised access to the service, its
              infrastructure, or other tenants;
            </li>
            <li>
              reverse engineer, decompile, or attempt to derive source code except to the extent
              permitted by applicable law;
            </li>
            <li>
              circumvent usage limits, security controls, or the resource limits of your plan;
            </li>
            <li>
              use the service to run configuration changes or commands on hosts you are not
              authorised to administer;
            </li>
            <li>
              transmit malware, conduct denial-of-service attacks, mine cryptocurrency without
              authorisation, or send spam; or
            </li>
            <li>
              use the service to build a competing product or to benchmark without our prior written
              consent.
            </li>
          </ul>
          <p>
            we may investigate suspected violations and may remove content or suspend access as
            described below.
          </p>
        </>
      ),
    },
    {
      id: 'your-content',
      title: '6. your hosts & content',
      body: (
        <>
          <p>
            as between you and us, you retain all rights to your content. you grant us a limited
            license to host, process, and transmit your content solely to provide and maintain the
            service. you are solely responsible for your content, your hosts, the configuration and
            commands you converge or run on them, and your compliance with laws applicable to them.
          </p>
          <p>
            konfig connects to hosts you already operate; you are responsible for owning or being
            authorised to manage every host you enrol, and for the effect that applying
            configuration or running commands has on it. agent enrolment tokens and the api token
            issued at sign-in grant the ability to manage your hosts; you are responsible for
            safeguarding any credentials you hold or download.
          </p>
        </>
      ),
    },
    {
      id: 'third-party',
      title: '7. third-party services',
      body: (
        <p>
          the service relies on third parties, including github for authentication, and interacts
          with the hosts, package repositories, and git or artifact sources you configure. your use
          of those services is governed by their own terms and policies, and we are not responsible
          for their acts, omissions, availability, or charges. you are responsible for the
          infrastructure you run your hosts on and any fees you incur for it.
        </p>
      ),
    },
    {
      id: 'fees',
      title: '8. fees',
      body: (
        <p>
          where the service is offered for a fee, applicable charges, billing cycles, and refund
          terms will be presented to you before purchase. unless stated otherwise, fees are
          exclusive of taxes, which you are responsible for. failure to pay may result in suspension
          or termination.
        </p>
      ),
    },
    {
      id: 'ip',
      title: '9. intellectual property',
      body: (
        <p>
          the service, including its software, design, and trademarks, is owned by us or our
          licensors and is protected by intellectual property laws. these terms grant you no rights
          in our intellectual property except the limited license expressly stated. feedback you
          provide may be used by us without restriction or obligation.
        </p>
      ),
    },
    {
      id: 'confidentiality',
      title: '10. confidentiality',
      body: (
        <p>
          each party may receive non-public information of the other. the receiving party will
          protect such information with reasonable care, use it only to perform under these terms,
          and not disclose it except to personnel or contractors bound by similar obligations, or as
          required by law.
        </p>
      ),
    },
    {
      id: 'warranties',
      title: '11. disclaimer of warranties',
      body: (
        <p>
          the service is provided <strong>"as is"</strong> and <strong>"as available"</strong>,
          without warranties of any kind, whether express, implied, or statutory, including implied
          warranties of merchantability, fitness for a particular purpose, title, and
          non-infringement. we do not warrant that the service will be uninterrupted, secure, or
          error-free, or that any converge or command will succeed on your hosts. some jurisdictions
          do not allow the exclusion of implied warranties, so some of the above may not apply to
          you.
        </p>
      ),
    },
    {
      id: 'liability',
      title: '12. limitation of liability',
      body: (
        <p>
          to the maximum extent permitted by law, in no event will we be liable for any indirect,
          incidental, special, consequential, exemplary, or punitive damages, or for any loss of
          profits, revenue, data, or goodwill, arising out of or relating to the service, even if
          advised of the possibility. our aggregate liability for all claims relating to the service
          will not exceed the greater of the amounts you paid us for the service in the twelve
          months before the event giving rise to the claim, or one hundred ([100]) us dollars.
          nothing in these terms excludes liability that cannot be excluded under applicable law
          (for example, for death or personal injury caused by negligence, or for fraud).
        </p>
      ),
    },
    {
      id: 'indemnification',
      title: '13. indemnification',
      body: (
        <p>
          you will defend, indemnify, and hold us and our affiliates harmless from and against any
          claims, damages, liabilities, and reasonable expenses (including legal fees) arising out
          of your content, your workloads, your use of the service, or your breach of these terms or
          of applicable law.
        </p>
      ),
    },
    {
      id: 'term-termination',
      title: '14. term, suspension & termination',
      body: (
        <p>
          these terms apply while you use the service. you may stop using the service at any time.
          we may suspend or terminate your access, with or without notice, if you breach these
          terms, create risk or legal exposure for us, or fail to pay applicable fees. upon
          termination your right to use the service ceases, your agents stop being managed, and we
          may delete your content and deregister your hosts after a reasonable period. sections that
          by their nature should survive termination will survive.
        </p>
      ),
    },
    {
      id: 'governing-law',
      title: '15. governing law',
      body: (
        <p>
          these terms and any dispute arising out of or relating to them or the service are governed
          by the laws of{' '}
          <strong>[governing jurisdiction, e.g. the state/country of the operator]</strong>, without
          regard to its conflict-of-laws rules and excluding the united nations convention on
          contracts for the international sale of goods. subject to the dispute-resolution section
          below, the courts located in <strong>[venue]</strong> will have exclusive jurisdiction,
          and you consent to their personal jurisdiction. mandatory consumer-protection rights in
          your country of residence are not affected by this clause.
        </p>
      ),
    },
    {
      id: 'disputes',
      title: '16. dispute resolution & arbitration',
      body: (
        <>
          <p>
            the parties will first attempt to resolve any dispute informally by contacting each
            other. if unresolved within thirty (30) days, the dispute will, to the extent permitted
            by applicable law, be finally settled by binding arbitration administered by{' '}
            <strong>[arbitral institution]</strong> under its rules, seated in{' '}
            <strong>[seat]</strong>, in the english language, by a single arbitrator.
          </p>
          <p>
            <strong>class-action waiver.</strong> to the extent permitted by law, disputes will be
            resolved only on an individual basis, and you waive any right to participate in a class,
            collective, or representative action. this section does not apply where prohibited by
            law, and nothing here prevents either party from seeking injunctive relief in a court of
            competent jurisdiction or, where applicable, bringing a claim in a small-claims court.
            consumers in the eea and other jurisdictions may have the right to bring proceedings in
            their local courts and to use online dispute-resolution mechanisms; those rights are
            preserved.
          </p>
        </>
      ),
    },
    {
      id: 'export',
      title: '17. export controls & sanctions',
      body: (
        <p>
          you must comply with all applicable export control and economic sanctions laws, including
          those of the united states, the european union, and the united kingdom. you represent that
          you are not located in, or a resident of, an embargoed territory, that you are not on any
          restricted-party list, and that you will not use the service for any purpose prohibited by
          such laws.
        </p>
      ),
    },
    {
      id: 'force-majeure',
      title: '18. force majeure',
      body: (
        <p>
          we are not liable for any failure or delay in performance caused by events beyond our
          reasonable control, including acts of god, war, terrorism, civil unrest, labour disputes,
          internet or utility failures, governmental action, or failures of third-party services or
          the hosts and infrastructure you operate.
        </p>
      ),
    },
    {
      id: 'changes',
      title: '19. changes to the service & terms',
      body: (
        <p>
          we may update these terms from time to time. if changes are material we will provide
          reasonable notice (for example, by posting the updated terms with a new effective date or
          by notifying you in the service). changes are effective when posted unless stated
          otherwise, and your continued use after they take effect constitutes acceptance.
        </p>
      ),
    },
    {
      id: 'general',
      title: '20. general',
      body: (
        <ul>
          <li>
            <strong>assignment.</strong> you may not assign these terms without our prior written
            consent; we may assign them in connection with a merger, acquisition, or sale of assets.
          </li>
          <li>
            <strong>entire agreement.</strong> these terms and the documents they incorporate are
            the entire agreement between the parties regarding the service and supersede prior
            agreements.
          </li>
          <li>
            <strong>severability.</strong> if any provision is held unenforceable, the remaining
            provisions remain in effect and the unenforceable provision will be modified to the
            minimum extent necessary.
          </li>
          <li>
            <strong>waiver.</strong> our failure to enforce a provision is not a waiver of our right
            to do so later.
          </li>
          <li>
            <strong>notices.</strong> we may give notice through the service or to the email
            associated with your account; you may contact us at <strong>[contact email]</strong>.
          </li>
          <li>
            <strong>no agency.</strong> these terms do not create any partnership, agency, or
            employment relationship.
          </li>
        </ul>
      ),
    },
    {
      id: 'contact-terms',
      title: '21. contact',
      body: (
        <p>
          questions about these terms can be directed to <strong>konfig</strong> at{' '}
          <strong>[contact email / address]</strong>.
        </p>
      ),
    },
  ],
}
