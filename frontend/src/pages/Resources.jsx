import { useNavigate } from 'react-router-dom';
import PageHeader from '../components/PageHeader';
import { useConfirmDialog } from '../context/ConfirmDialogContext';

// How SkyDmg computes damage, in plain words, plus a worked example. The formula and DPS sections
// describe lib/finalDamage.js; keep them in step with it. The Sven table is the Damage page's Total
// DPS (the simulated fight average) for the build described under it, with the God Potion on as
// picking a target turns it on. Recompute it if the damage model changes.
const SVEN_WEAPONS = ['Pooch Sword', 'Fragged Pooch Sword', 'Tormentor'];
const SVEN_ROWS = [
  { armor: 'Fiery Crimson', dps: [233213, 247078, 376886], code: 'hZFfb5swFMW_ynSf_UA3bdJ4o9RJUPgniDRV1RQZuKEWxo7wJVkb5btPENqtmcLezLHPj3vOPcEB3M8MlBGV6QncExxR7I0eTrICF9Ik8Vfb_EeSPQCD1lRyJ7Gz4J7OZwbPqFqk98eLgGePWz8LojyJtyseRnxz5QJLYjjcOYO_fEZLeyUIbzD8Fc83aeht-CxHYV1LXdsblJAvl0G8zGcZhTF0C3CfJJt5t8ayUaL8kyNKwg2PtzH316Hnz49fKiOaa6cfJt56fmJUdO265-F85bUyB7T_2DLP5-F_trW_rHqPFAzWZRYsFkEMDEhiBy6EfMnjBy97vKYoPKAaKM554JDoaqTIFBbcJ8gPqD-lomxaYQk7-MlAEHWy6Gmcc_ixEi_Y5SQuCypNWwgKL9BvDgPbvBTKlM0kfXEcBqUgMTy0k_jVYXA0apePrEn8Pg4jNPVKXF8USrziR3Goz1SpIWm0V5I8ILjU9fiXHMlfUoML2mgEBr3Fh17XaLR8xWpKsBPK4ngXjZEjU-G72ooaPwrSlm_Rz0OxxWqfYleiprFSBlLvsNNC-Z1srdE5ibIZl8bAHkXXXpq-Y2NxZi2VunwqrKXR6RjRgutMmSdMYNXbEOff' },
  { armor: 'Infernal Crimson', dps: [370609, 392481, 601094], code: 'fZHdjpswEIVfpZprX7CttlK5Y4mToPAniFRVVRUZmLAWxo7wJOlulHevcNhtN1VyZ459PuacOcEB_M8MlBGN2RP4Jzii2Bk9nmQDPuRZFi435fesmAGD3jRyK3Gw4J_OZwbPqHqk98dROudFGsSbsIiSMks3Sx4nfH1lBEtiPDw8joj6GS3tlCC8jQmXvFzncbDmd1EK21bq1t4GxXyxiNJFeRdTGUN3GE9Ztr4P0Fh3StR_AyVZvObpJuXhKg7CmyE814cyort2hnEWrO7aKlR07Xri8c3unalV5oD2P1sRhDy-vTZn3V3WvkOKRuuiiObzKAUGJHEAH2K-4OksKH5cUxQeUI0U7zxySAwtUmIqC_5PKA-oP-Wi7nphCQf4xUAQDbLak5tz_LESLziUJC47qk1fCYov0K8eA9u9VMrU3SR98TwGtSAxPrST-OgxOBq1LR1rEr-5YYSmvRLXF5USr_hRHOszTW5IGh3UJA8IPg17_EdO5G-pwQdtNAKDvcXZXrdotHzFZkqwFcqiu0tc5MQ0-K72osWPgrT1W_TzWGy13OU41KjJVcpA6i0OWqhwkL01uiRRd25pDOxRDP2l6QfmijMrqdTlU2Erjc5dRAu-N2WeMJFVb0Oc_wA' },
  { armor: 'Wolfhound', dps: [486013, 522233, 304830], code: 'fZFbb5tAEIX_SjXP-0BatVJ5IxhfZG4yrqKoqqwBxmTFsmuxY7tJ5P9egUlaE9S35ex8hzlnX-EE7mcBymBpjgzuK5wJD0Z3J1mCC2mS-Mtd9pBsZiCgMaXcS2otuK-Xi4AnUg3x-_BDEs6XyY94tlsGYRRsJ4jiiSwfFDJNUP4yyLZp6G2DCVJRVUld2QkuDBaLVbzIJqjcGJ5C7pNkOzWvqagVFn-3i5JwG8S7OPDXoeePFwPL2B3unD6cMliPST9MvPV_sZwUj6n7IBzXdwtVypzIfsA2nh-EH5q_RQ_XJzsQrzp0sVnN56sYBLCkFlwIg0UQz7zN49hF0YlU5-JcOh_GtiKOTG7B_QnZifSnFIu6QcvUwi8ByNzK_Mj9nt2PFT5TmzFen6QwTY4cXk2_OQJs_ZwrU9SD9MVxBBTI2A3aQfzqCDgbtc96r0H83i-Dmo8Kxxe5whe6Fbv6TJkalkZ7BcsTgcvtkf6RI_lbanBBG00g4GhpdtQVGS1fqBwS7FFZ6u-iPnJkSnpXG6zoVpC2eIt-6YrNl4eU2oI095UKkHpPrUblt7KxRmeMRd0_mgB7xra5Nn0n-uLMWip1_VRUSaPTPqIF1xkyDzYrq96WuPwB' },
  { armor: 'Fragged Wolfhound', dps: [506168, 543893, 314953], code: 'fZFbj5swEIX_SjXPfmBbtVJ5Y4lzUbgJqFZVVUUGJqyFsSM8JN2N8t8rCLttslHezLG_w5wzR9iD-5mBMqIyPYF7hAOKndHDSVbgQhLH_nKTPcXpDBi0ppJbiZ0F93g6MXhG1SK9P85yL035bPMUB_Nl_COabZY8CHl-gyyf0dJOCcI7tL_kWZ4EXs5vOCisa6lre4cP-GKxihbZDbowhu6hj3Gc3-I0lo0S5b-pwzjIebSJuL8OPP96ULAkhsODM4ZWRjTXpB_E3vouVqCia-qRB9e1XkK1Mnu0H7DU83nwYSOX6O680h3SakAX6Wo-X0XAgCR24ELAFzyaeenPaxeFe1SDi3MafEh0NVJoCgvuL8j2qD8lomxaYQk7-M1AEHWy6Gmcc_ixEi_YZSTOqylNWwgKzqbfHAa2eSmUKZtJ-uI4DEpBYnhoJ_Grw-Bg1DYbvSbx-ziM0NQrcX1RKPGKl-JQn6kSQ9JoryS5R3Cp6_E_OZR_pAYXtNEIDHqLs17XaLR8xWpKsBXK4ngXjpFDU-G72ooaLwVpy7fop6HYYrlLsCtR01gpA6m32Gmh_E621uiMRNmMS2NgD6Jrz00_sLE4s5ZKnT8V1tLoZIxowXWmzJPNyqq3IU5_AQ' },
];
const REVENANT_AXE = { fiery: 284322, wolfhound: 255046 };

const panel = 'bg-neutral-800/60 border border-neutral-700 rounded-md p-3 flex flex-col gap-2';
const link = 'underline text-blue-300 hover:text-blue-200';
// Thousands, so a rounding digit never disagrees with the Damage page.
const fmt = (n) => `${Math.round(n / 1000).toLocaleString('en-US')}k`;

function Formula({ children }) {
  return <pre className="bg-neutral-900/80 border border-neutral-700 rounded p-2 overflow-x-auto text-xs leading-5 text-neutral-100">{children}</pre>;
}

function Sheet({ href, children }) {
  return (
    <a className={link} href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

export default function Resources() {
  const navigate = useNavigate();
  const { confirmDialog } = useConfirmDialog();
  // Same ask as Import from Clipboard: opening a build replaces the reader's own.
  async function openBuild(code) {
    if (await confirmDialog('Open this build? This will replace your current build.')) navigate(`/loadout/${code}`);
  }
  const best = Math.max(...SVEN_ROWS.flatMap((r) => r.dps));
  return (
    <div className="min-h-screen flex flex-col items-center p-4">
      <PageHeader title="Calculations" />

      <div className="w-full max-w-[700px] flex flex-col gap-4 text-sm text-neutral-200 leading-relaxed">
        <p>How SkyDmg turns a loadout into one number. Every figure on this page comes from the calculator itself.</p>

        <section className={panel}>
          <h2 className="font-semibold text-white">The damage formula</h2>
          <Formula>
            {`Initial Damage = (5 + Damage) × (1 + Strength / 100)

Final Damage = Initial Damage × Additive × Weapon Bonus
               × Multiplicative × (1 + Crit Damage / 100)`}
          </Formula>
          <ul className="list-disc pl-5 flex flex-col gap-1">
            <li>
              <b>Additive</b> is 1 plus every "+X% damage" bonus added together: Combat Level, enchants like Sharpness and Giant
              Killer, One For All's +500%, and so on.
            </li>
            <li>
              <b>Weapon Bonus</b> is the held weapon's own "+X% damage" ability, kept as its own factor. Atomsplit Katana's +300%
              to Endermen is a 4x here, not another +300% on the Additive pile.
            </li>
            <li>
              <b>Multiplicative</b> is every "x" bonus multiplied together, like Crown of Avarice, Skyblock Level and armor set
              bonuses.
            </li>
            <li>The target's Damage Reduction and Defense come off last, and the result is rounded down.</li>
          </ul>
        </section>

        <section className={panel}>
          <h2 className="font-semibold text-white">Why +10% isn't always +10%</h2>
          <p>
            Additive bonuses share one pool. With +300% already in it the pool is 4.0, and another +10% makes it 4.1: only 2.5%
            more damage. A 1.1x multiplier is 10% more no matter what else you have.
          </p>
          <p>
            That's why the Optimizer never ranks by the number on a tooltip. It puts each upgrade into your real build and
            measures what actually changes.
          </p>
        </section>

        <section className={panel}>
          <h2 className="font-semibold text-white">From one hit to DPS</h2>
          <ul className="list-disc pl-5 flex flex-col gap-1">
            <li>
              Hits per second come from a table of Attack Speed breakpoints, not a smooth curve. Between two breakpoints, more
              Attack Speed does nothing. Bonus Attack Speed caps at 100, or 150 with the full Thermodynamic set, and bows have
              their own table.
            </li>
            <li>Below 100% Crit Chance, DPS averages critical and normal hits by your real chance.</li>
            <li>
              Procs are added on top: Venomous, Thunderlord, Fire Aspect, Crimson Swipe, and Wolfhound's Beast Swipe, which lands
              every melee hit twice.
            </li>
            <li>Terminator fires three arrows, and Duplex boosts only one of them.</li>
            <li>
              Against a mob with known HP, DPS is averaged over the whole fight. Execute and Prosecute grow as the mob's HP drops
              and Venomous stacks up over time, so both count properly.
            </li>
          </ul>
        </section>

        <section className={panel}>
          <h2 className="font-semibold text-white">Sven Packmaster: Wolfhound or Crimson?</h2>
          <p className="text-neutral-400">
            Fight-average DPS against Sven Packmaster. Combat 60, Skyblock Level 300, Wolf Slayer 9, Molten equipment, a level 100
            Legendary Griffin and the God Potion. No enchants, reforges or Potato Books, so only the gear changes. Crimson is at max stars.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-right tabular-nums border-collapse">
              <thead>
                <tr className="text-neutral-400 text-xs">
                  <th className="text-left font-normal py-1 pr-2">Armor</th>
                  {SVEN_WEAPONS.map((w) => (
                    <th key={w} className="font-normal py-1 px-2">
                      {w}
                    </th>
                  ))}
                  <th className="font-normal py-1 pl-2">
                    <span className="sr-only">Build</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {SVEN_ROWS.map((r) => (
                  <tr key={r.armor} className="border-t border-neutral-700">
                    <td className="text-left py-1 pr-2 text-white">{r.armor}</td>
                    {r.dps.map((v, i) => (
                      <td key={SVEN_WEAPONS[i]} className={`py-1 px-2 ${v === best ? 'text-green-300 font-semibold' : ''}`}>
                        {fmt(v)}
                      </td>
                    ))}
                    <td className="py-1 pl-2">
                      <button
                        type="button"
                        className={`${link} cursor-pointer`}
                        onClick={() => openBuild(r.code)}
                        aria-label={`Open the ${r.armor} and Pooch Sword build`}
                      >
                        Open
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="list-disc pl-5 flex flex-col gap-1">
            <li>
              With Pooch Sword, Wolfhound beats even Infernal Crimson. A full Wolfhound set turns on Pooch Sword's Pack
              Mentality, 2.5x against wolves, and Beast Swipe lands every hit twice.
            </li>
            <li>
              Pack Mentality only works with Pooch Sword. Hold Tormentor and Crimson pulls ahead again, and Infernal Crimson with
              Tormentor is the strongest pair here.
            </li>
            <li>
              Away from wolves Wolfhound has nothing to trigger. Against Revenant Horror with Axe of the Shredded it does{' '}
              {fmt(REVENANT_AXE.wolfhound)}, below Fiery Crimson's {fmt(REVENANT_AXE.fiery)}.
            </li>
          </ul>
          <p className="text-neutral-400">Open loads the Pooch Sword build. Pick Sven Packmaster as the target to see these numbers.</p>
        </section>

        <section className={panel}>
          <h2 className="font-semibold text-white">Community testing</h2>
          <p>Spreadsheets and threads from players whose testing these numbers lean on.</p>
          <ul className="list-disc pl-5 flex flex-col gap-1">
            <li>
              Type-specific sword damage, tested by hand:{' '}
              <Sheet href="https://docs.google.com/spreadsheets/d/1ZtE1TW7NhxHzzqlCt44nCUC7-lLZH7I9cCDq5EMxAcY/edit?gid=0#gid=0">spreadsheet</Sheet>
            </li>
            <li>
              Warden vs 1B Crown of Avarice, Hypermax vs Enderman and Blaze:{' '}
              <Sheet href="https://docs.google.com/spreadsheets/d/1Rw63tQAxVF-vHiIpxubARTFYFiMy98Q63Cp1xHGMlhk/edit?gid=0#gid=0">spreadsheet</Sheet>{' '}
              and{' '}
              <Sheet href="https://hypixel.net/threads/warden-or-coa-need-damage-clarification-insane-manifesto.6133326/#post-41844436">
                forum post
              </Sheet>
            </li>
            <li>
              Ability Damage:{' '}
              <Sheet href="https://docs.google.com/spreadsheets/d/1Rw63tQAxVF-vHiIpxubARTFYFiMy98Q63Cp1xHGMlhk/edit?pli=1&gid=47634792#gid=47634792">
                spreadsheet
              </Sheet>
            </li>
            <li>
              Pet levelling curves:{' '}
              <Sheet href="https://docs.google.com/spreadsheets/d/1b8-X2D6HKN5GP30KhZL4Y8NunzaH7fRlzjd98wZJh78/edit?gid=0#gid=0">spreadsheet</Sheet>
            </li>
          </ul>
        </section>
      </div>
    </div>
  );
}
