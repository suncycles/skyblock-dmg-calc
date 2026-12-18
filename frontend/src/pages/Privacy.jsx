import PageHeader from '../components/PageHeader';

function ExternalLink({ href, children }) {
  return (
    <a className="underline text-blue-300 hover:text-blue-200" href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

function Section({ title, children }) {
  return (
    <section className="bg-neutral-800/60 border border-neutral-700 rounded-md p-3">
      <h2 className="font-semibold text-white mb-1">{title}</h2>
      {children}
    </section>
  );
}

// Every claim here describes what the code does. Update it when storage, imports, share links,
// analytics or ads change. AdSense requires the cookie and opt-out wording in the Ads section:
// https://support.google.com/adsense/answer/1348695
export default function Privacy() {
  return (
    <div className="min-h-screen flex flex-col items-center p-4">
      <PageHeader title="Privacy" />

      <div className="w-full max-w-[700px] flex flex-col gap-4 text-sm text-neutral-200">
        <p>SkyDmg has no accounts and never asks for your name, email or password.</p>

        <Section title="Your builds">
          <p>
            Builds, saved loadouts and settings stay in your browser's storage. Clear this site's data in your browser
            to delete them.
          </p>
        </Section>

        <Section title="Hypixel import">
          <p>
            Your Minecraft username goes to our server, which looks it up on{' '}
            <ExternalLink href="https://playerdb.co/">PlayerDB</ExternalLink> and reads your public SkyBlock profile from
            Hypixel. We don't save the username or the profile on our server. The last username, gear and stats you
            import stay in your browser.
          </p>
        </Section>

        <Section title="Share links">
          <p>
            Export to Clipboard saves a copy of your build on our server, without your username. Anyone with the link can
            open it, and it doesn't expire. Send us the link if you want it deleted.
          </p>
        </Section>

        <Section title="Ads">
          <p>SkyDmg uses Google AdSense to show ads.</p>
          <ul className="list-disc list-inside flex flex-col gap-1 mt-1">
            <li>
              Third-party vendors, including Google, use cookies to serve ads based on your past visits to this site or
              other sites.
            </li>
            <li>
              Google's advertising cookies let it and its partners serve ads based on your visits to this site and other
              sites.
            </li>
            <li>
              You can turn off personalized ads in Google's{' '}
              <ExternalLink href="https://www.google.com/settings/ads">Ads Settings</ExternalLink>, or for other vendors at{' '}
              <ExternalLink href="https://www.aboutads.info/choices/">aboutads.info</ExternalLink>.
            </li>
          </ul>
          <p className="mt-1">
            See{' '}
            <ExternalLink href="https://policies.google.com/technologies/partner-sites">
              how Google uses data from sites like this one
            </ExternalLink>
            .
          </p>
        </Section>

        <Section title="Hosting and visit counts">
          <p>
            Cloudflare hosts the site and counts visits with{' '}
            <ExternalLink href="https://www.cloudflare.com/web-analytics/">Web Analytics</ExternalLink>, which doesn't use
            cookies. Our server also checks your IP address to limit how often you can import or share.
          </p>
          <p className="mt-1">
            Pages also load fonts from Google, some item data from GitHub and an avatar from mc-heads.net. Like any site
            you connect to, they can see your IP address.
          </p>
        </Section>

        <Section title="Contact">
          <p>
            Questions, or want a share link deleted? Message{' '}
            <ExternalLink href="https://ko-fi.com/sammui">sammui on Ko-fi</ExternalLink>.
          </p>
        </Section>

        <p className="text-xs text-neutral-500 italic">Last updated December 13, 2026.</p>
      </div>
    </div>
  );
}
