import PageHeader from '../components/PageHeader';
import { PATCH_NOTES } from '../lib/patchNotes';

const formatDate = (iso) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });

export default function Patches() {
  return (
    <div className="min-h-screen flex flex-col items-center p-4">
      <PageHeader title="Patches" />

      <div className="w-full max-w-[700px] flex flex-col gap-4 text-sm text-neutral-200">
        <p>Everything that changed in SkyDmg, newest first.</p>

        {PATCH_NOTES.map((entry) => (
          <section key={entry.date} className="bg-neutral-800/60 border border-neutral-700 rounded-md p-3">
            <h2 className="font-semibold text-white mb-1.5">
              <time dateTime={entry.date}>{formatDate(entry.date)}</time>
            </h2>
            <ul className="list-disc pl-5 flex flex-col gap-1">
              {entry.items.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
