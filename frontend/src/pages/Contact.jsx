import PageHeader from '../components/PageHeader';

// One row per way to reach the developer. Add a row here; nothing else needs to change. A row
// without href shows its handle as plain text (a Discord username has no link).
const CHANNELS = [
  { name: 'Discord server', handle: 'discord.gg/sRVadwjpN', href: 'https://discord.gg/sRVadwjpN', note: 'Join for updates.' },
  { name: 'Discord DM', handle: '@suncycles', note: 'Message me directly.' },
  { name: 'Ko-fi', handle: 'sammui', href: 'https://ko-fi.com/sammui' },
];

export default function Contact() {
  return (
    <div className="min-h-screen flex flex-col items-center p-4">
      <PageHeader title="Contact" />

      <div className="w-full max-w-[700px] flex flex-col gap-4 text-sm text-neutral-200">
        <p>Found a wrong number, a missing item or a bug? Have an idea? Get in touch.</p>

        <ul className="flex flex-col gap-2">
          {CHANNELS.map((c) => (
            <li key={c.name} className="bg-neutral-800/60 border border-neutral-700 rounded-md p-3 flex flex-col gap-0.5">
              <span className="text-xs uppercase tracking-wide text-neutral-400">{c.name}</span>
              {c.href ? (
                <a className="font-semibold text-blue-300 hover:text-blue-200 underline w-fit" href={c.href} target="_blank" rel="noreferrer">
                  {c.handle}
                </a>
              ) : (
                <span className="font-semibold text-white select-all w-fit">{c.handle}</span>
              )}
              {c.note && <span className="text-neutral-400">{c.note}</span>}
            </li>
          ))}
        </ul>

        <p className="text-neutral-300">
          If a number looks wrong, send a share link to the build and say which mob you picked.
        </p>
      </div>
    </div>
  );
}
