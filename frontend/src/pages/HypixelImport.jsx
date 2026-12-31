import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useBuild } from '../context/BuildContext';
import { useItemData } from '../context/ItemDataContext';
import {
  fetchHypixelImport,
  mapHypixelImportToLoadout,
  resolveGearSummary,
  buildWeaponInventoryList,
  HypixelImportError,
} from '../lib/hypixelImport';
import { ARMOR_SLOTS } from '../lib/armorSlots';
import { EQUIPMENT_SLOTS } from '../lib/equipmentSlots';
import { ENTRY_DISMISSED_KEY } from '../lib/entryScreen';
import { rememberImport, loadLastImport } from '../lib/lastImport';
import { formatItemName } from '../lib/mcText';
import { derivePetDisplayName } from '../lib/petData';
import { isUltimateEnchant, titleCaseEnchantId } from '../lib/enchantEffects';
import { getPowerById } from '../lib/accessoryPowers';
import WeaponIcon from '../components/WeaponIcon';
import PageHeader from '../components/PageHeader';

const panel =
  'bg-[#c6c6c6] border-[3px] border-t-white border-l-white border-b-[#555555] border-r-[#555555] outline outline-2 outline-black';

// Raised-bevel button treatment for every selectable row on the Review screen - weapon candidates,
// Wardrobe source sets, per-slot include toggles - mirroring this page's Import button
// (grey unselected, green selected) rather than native radio and checkbox inputs, so a group of
// options reads as a stack of buttons.
const optionButtonBase =
  'flex items-center gap-2 px-2.5 py-2 text-sm text-left border-[3px] outline outline-2 outline-black transition-[filter] w-full min-w-0';
const optionButtonOff =
  'bg-[#8b8b8b] border-t-[#c9c9c9] border-l-[#c9c9c9] border-b-[#4a4a4a] border-r-[#4a4a4a] text-white cursor-pointer hover:brightness-110';
const optionButtonOn =
  'bg-[#3a8f3a] border-t-[#6fd66f] border-l-[#6fd66f] border-b-[#1f4f1f] border-r-[#1f4f1f] text-white cursor-pointer hover:brightness-110';
const optionButtonDisabled =
  'bg-black/10 border-t-black/10 border-l-black/10 border-b-black/10 border-r-black/10 text-black/40 cursor-default';

// "Don't import a weapon" - a real, explicit choice alongside the real candidates, not just
// "nothing picked" (see the Review step's weapon section below for why that distinction matters).
const SKIP_WEAPON = 'skip';

// Same "explicit skip" treatment for the pet picker, offered alongside every owned pet.
const SKIP_PET = 'skip';

// Icon-only square tiles for the Pet grid: a full name-and-level row per pet doesn't scale to
// accounts with 100+ pets, so this shows the skull icon, with name, level and equipped state in the
// `title` tooltip and corner badges.
const petTileBase =
  'relative flex items-center justify-center w-10 h-10 border-[3px] outline outline-2 outline-black transition-[filter] cursor-pointer hover:brightness-110 shrink-0';
const petTileOff =
  'bg-[#8b8b8b] border-t-[#c9c9c9] border-l-[#c9c9c9] border-b-[#4a4a4a] border-r-[#4a4a4a]';
const petTileOn =
  'bg-[#3a8f3a] border-t-[#6fd66f] border-l-[#6fd66f] border-b-[#1f4f1f] border-r-[#1f4f1f]';

function GearRow({ item, checked, onToggle }) {
  if (!item) {
    return (
      <div className={`${optionButtonBase} ${optionButtonDisabled}`}>
        <span className="italic">Nothing worn</span>
      </div>
    );
  }
  return (
    <button type="button" onClick={onToggle} className={`${optionButtonBase} justify-between ${checked ? optionButtonOn : optionButtonOff}`}>
      <span className="flex items-center gap-2 min-w-0">
        <WeaponIcon id={item.id} material={item.material} alt={item.name} className="w-5 h-5 object-contain pixelated shrink-0" color={item.color} />
        <span className="truncate">{formatItemName(item.name)}</span>
      </span>
      {checked && <span className="shrink-0 text-xs font-bold">✓</span>}
    </button>
  );
}

// Compact 4-icon preview for a Wardrobe set's pieces, used in the Armor/Equipment Source pickers.
function WardrobeSetPreview({ set, slots, itemData }) {
  return (
    <span className="flex items-center gap-1 shrink-0">
      {slots.map((slot) => {
        const item = resolveGearSummary(set[slot], itemData);
        return (
          <span key={slot} title={item ? formatItemName(item.name) : 'Empty'}>
            {item ? (
              <WeaponIcon id={item.id} material={item.material} alt={item.name} className="w-5 h-5 object-contain pixelated" color={item.color} />
            ) : (
              <span className="block w-5 h-5 bg-white/15" />
            )}
          </span>
        );
      })}
    </span>
  );
}

// "Currently worn" + one row per non-empty Wardrobe set, with a 4-icon preview - shared by both
// the Armor Source and Equipment Source pickers on the Review screen. Renders nothing when the
// account has no saved sets for this slot group (nothing to choose between).
function WardrobeSourcePicker({ label, sets, slots, itemData, choice, onChange }) {
  if (!sets?.length) return null;
  return (
    <div className="flex flex-col gap-1">
      <div className="text-[11px] font-bold text-black uppercase tracking-wide">{label}</div>
      <div className="flex flex-col gap-1">
        <button
          type="button"
          onClick={() => onChange(null)}
          className={`${optionButtonBase} justify-between ${choice == null ? optionButtonOn : optionButtonOff}`}
        >
          <span>Currently worn</span>
          {choice == null && <span className="shrink-0 text-xs font-bold">✓</span>}
        </button>
        {sets.map((set) => (
          <button
            key={set.index}
            type="button"
            onClick={() => onChange(set.index)}
            className={`${optionButtonBase} justify-between ${choice === set.index ? optionButtonOn : optionButtonOff}`}
          >
            <span className="flex items-center gap-2 min-w-0">
              <span className="shrink-0">Wardrobe Set {set.index}</span>
              <WardrobeSetPreview set={set} slots={slots} itemData={itemData} />
            </span>
            {choice === set.index && <span className="shrink-0 text-xs font-bold">✓</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

// Resolves a chosen Wardrobe set index (the set's real in-game slot number) against a sets array,
// falling back to currently-worn when nothing's picked - matched by `.index`, not array position,
// since empty sets are already filtered out worker-side and can leave gaps.
function pickSource(sets, choice, fallback) {
  return choice == null ? fallback : sets?.find((s) => s.index === choice);
}

// What the Review screen starts on for a freshly fetched profile.
function defaultPicks(raw) {
  // Whichever pet Hypixel reports as currently equipped, same "start from what's real" default as
  // the armor/equipment slots below - SKIP_PET if the account has no pets or none is flagged active.
  const activePetIndex = (raw.pets || []).findIndex((p) => p.active);
  // The loadout that's worn right now: both sets worn, and its pet out if any matches.
  const loadouts = raw.loadouts || [];
  const worn = loadouts.filter((l) => l.armorSetIndex == null && l.equipmentSetIndex == null);
  const bySlot = { ...raw.armor, ...raw.equipment };
  return {
    weaponChoice: null,
    petChoice: activePetIndex !== -1 ? activePetIndex : SKIP_PET,
    wardrobeChoice: null,
    wardrobeEquipmentChoice: null,
    loadoutChoice: (worn.find((l) => raw.pets?.[l.petIndex]?.active) || worn[0])?.id ?? null,
    // No loadouts (or an older Worker that doesn't send them): the wardrobe pickers are all there is.
    showWardrobes: loadouts.length === 0,
    // Pre-checked for every slot Hypixel actually reports something worn in - an empty slot has nothing to import either way.
    includedSlots: new Set([...ARMOR_SLOTS, ...EQUIPMENT_SLOTS].filter((slot) => bySlot[slot])),
  };
}

// Imports worn armor, equipment and Accessory Power, plus computed pet level, attribute levels and
// the skill levels, from a Hypixel account. Accessory Power and levels import unconditionally;
// weapon, pet and each armor or equipment slot go through a Review step first - weapon because
// Skyblock has no dedicated weapon slot and the Worker returns every carried candidate, pet because
// an account may own many (the equipped one is pre-selected), and the gear slots because the user
// may want to keep what a slot already holds. By default one of the account's in-game Loadouts
// supplies armor, equipment, pet, Power Stone and Tuning; "Use Wardrobes instead" opens the per-set
// pickers. Can auto-run on mount when EntryScreen navigates here with a username, or reopen the last
// import when Landing's Loadouts button does with `reopen`.
export default function HypixelImport() {
  const navigate = useNavigate();
  const location = useLocation();
  const {
    importHypixelLoadout,
    checkpointFullBuild,
    importHypixelAttributes,
    importHypixelBlessingInputs,
    importHypixelEssencePerks,
    importHypixelPlayerStats,
    importHypixelBestiaryMaxedMobs,
    importHypixelCombinedMythologicalBestiaryTiers,
    importHypixelMaxedCollectionsCount,
    importHypixelCollections,
    importHypixelGoldenDragonInputs,
    setHasJellyfishPet,
    importHypixelWeaponList,
    setGodPotionActive,
    setDungeonClass,
    importHypixelDungeonClassLevels,
  } = useBuild();
  const { itemData } = useItemData();
  const [username, setUsername] = useState(() => location.state?.username || loadLastImport()?.username || '');
  const [status, setStatus] = useState('idle'); // idle | loading | picking-profile | reviewing
  const [error, setError] = useState(null);
  const [profileChoice, setProfileChoice] = useState(null); // { uuid, username, profiles }
  const [rawImport, setRawImport] = useState(null);
  const [weaponChoice, setWeaponChoice] = useState(null); // null = undecided, SKIP_WEAPON, or a raw.weapons index
  const [petChoice, setPetChoice] = useState(null); // SKIP_PET, or a raw.pets index (pre-selected to whichever is active)
  const [wardrobeChoice, setWardrobeChoice] = useState(null); // null = currently worn, or a raw.wardrobeSets index
  const [wardrobeEquipmentChoice, setWardrobeEquipmentChoice] = useState(null); // null = currently worn, or a raw.wardrobeEquipmentSets index
  const [includedSlots, setIncludedSlots] = useState(() => new Set());
  const [loadoutChoice, setLoadoutChoice] = useState(null); // an in-game loadout's id, or null
  const [showWardrobes, setShowWardrobes] = useState(false); // the old per-set pickers instead of a loadout
  const autoRanRef = useRef(false);
  const usernameRef = useRef(null);

  function openReview(raw, picks) {
    setRawImport(raw);
    setWeaponChoice(picks.weaponChoice);
    setPetChoice(picks.petChoice);
    setWardrobeChoice(picks.wardrobeChoice);
    setWardrobeEquipmentChoice(picks.wardrobeEquipmentChoice);
    setLoadoutChoice(picks.loadoutChoice);
    setShowWardrobes(picks.showWardrobes);
    setIncludedSlots(picks.includedSlots);
    setStatus('reviewing');
  }

  async function runImport(uuid, byUuid, profile) {
    setError(null);
    setStatus('loading');
    try {
      const raw = await fetchHypixelImport(uuid, { byUuid, profile });
      if (raw.needsProfileSelection) {
        setProfileChoice(raw);
        setStatus('picking-profile');
        return;
      }
      openReview(raw, defaultPicks(raw));
    } catch (err) {
      setError(err instanceof HypixelImportError ? err.message : 'Import failed - see console for details.');
      if (!(err instanceof HypixelImportError)) console.error('Hypixel import failed:', err);
      setStatus('idle');
    }
  }

  function toggleSlot(slot) {
    setIncludedSlots((prev) => {
      const next = new Set(prev);
      if (next.has(slot)) next.delete(slot);
      else next.add(slot);
      return next;
    });
  }

  // Switching Armor/Equipment Source re-checks/unchecks that group's 4 slots to match what the
  // newly chosen source actually has (same "pre-checked when present" rule as the initial load) -
  // the other group's slots are untouched.
  function updateIncludedFromSource(slots, source) {
    setIncludedSlots((prev) => {
      const next = new Set(prev);
      for (const slot of slots) {
        if (source?.[slot]) next.add(slot);
        else next.delete(slot);
      }
      return next;
    });
  }

  function handleWardrobeChoice(choice) {
    setWardrobeChoice(choice);
    updateIncludedFromSource(ARMOR_SLOTS, pickSource(rawImport.wardrobeSets, choice, rawImport.armor));
  }

  function handleWardrobeEquipmentChoice(choice) {
    setWardrobeEquipmentChoice(choice);
    updateIncludedFromSource(EQUIPMENT_SLOTS, pickSource(rawImport.wardrobeEquipmentSets, choice, rawImport.equipment));
  }

  async function handleConfirmImport() {
    const weaponIndex = typeof weaponChoice === 'number' ? weaponChoice : null;
    // A loadout fills in its sets, pet, Power Stone and Tuning; anything it leaves unset stays as
    // whatever is active on the account.
    const activePetIndex = (rawImport.pets || []).findIndex((p) => p.active);
    const selection = chosenLoadout
      ? {
          weaponIndex,
          petIndex: chosenLoadout.petIndex ?? (activePetIndex !== -1 ? activePetIndex : null),
          excludedSlots: new Set(),
          wardrobeSetIndex: chosenLoadout.armorSetIndex,
          wardrobeEquipmentSetIndex: chosenLoadout.equipmentSetIndex,
        }
      : {
          weaponIndex,
          petIndex: typeof petChoice === 'number' ? petChoice : null,
          excludedSlots: new Set([...ARMOR_SLOTS, ...EQUIPMENT_SLOTS].filter((slot) => !includedSlots.has(slot))),
          wardrobeSetIndex: wardrobeChoice,
          wardrobeEquipmentSetIndex: wardrobeEquipmentChoice,
        };
    const source = chosenLoadout
      ? {
          ...rawImport,
          accessory: rawImport.accessory && {
            ...rawImport.accessory,
            selectedPower: chosenLoadout.powerStone ?? rawImport.accessory.selectedPower,
            tuning: chosenLoadout.tuning ?? rawImport.accessory.tuning,
          },
        }
      : rawImport;
    const {
      loadout,
      attributes,
      playerStats,
      bestiaryMaxedMobs,
      combinedMythologicalBestiaryTiers,
      maxedCollectionsCount,
      collections,
      goldenDragonInputs,
      blessingInputs,
      essencePerks,
      hasJellyfishPet,
      dungeonClass,
    } = await mapHypixelImportToLoadout(source, itemData, selection);
    // Null entries only clear empty slots, so they don't count as something to import.
    if (Object.values(loadout).every((entry) => entry == null)) {
      setError("Nothing selected to import.");
      return;
    }
    // One Undo step takes back the gear, levels, attributes and class this import replaces.
    checkpointFullBuild();
    importHypixelLoadout(loadout);
    if (Object.keys(attributes).length > 0) importHypixelAttributes(attributes);
    importHypixelBlessingInputs(blessingInputs);
    importHypixelEssencePerks(essencePerks);
    if (Object.keys(playerStats).length > 0) importHypixelPlayerStats(playerStats);
    // The class the account last picked in-game, and its level - see lib/dungeonClass.js.
    if (dungeonClass) {
      // Levels first: setDungeonClassLevel writes whichever class is currently picked, so the map
      // has to land before the picker moves.
      importHypixelDungeonClassLevels(dungeonClass.levels);
      setDungeonClass(dungeonClass.id);
    }
    importHypixelBestiaryMaxedMobs(bestiaryMaxedMobs);
    importHypixelCombinedMythologicalBestiaryTiers(combinedMythologicalBestiaryTiers);
    importHypixelMaxedCollectionsCount(maxedCollectionsCount);
    importHypixelCollections(collections);
    importHypixelGoldenDragonInputs(goldenDragonInputs);
    setHasJellyfishPet(hasJellyfishPet);
    // A fresh import turns God Potion on. Picking a Catacombs target mob still turns it back off -
    // see BuildContext's toggleTargetMob.
    setGodPotionActive(true);
    importHypixelWeaponList(await buildWeaponInventoryList(rawImport, itemData));
    rememberImport(
      { uuid: rawImport.uuid, username: rawImport.username || username.trim(), profileId: rawImport.profile?.profile_id },
      rawImport,
      { weaponChoice, petChoice, wardrobeChoice, wardrobeEquipmentChoice, loadoutChoice, showWardrobes, includedSlots },
    );
    // The menu reaches this page with the entry screen still up, which would cover the new build.
    sessionStorage.setItem(ENTRY_DISMISSED_KEY, '1');
    navigate('/');
  }

  function handleSubmit(e) {
    e.preventDefault();
    if (!username.trim()) return;
    runImport(username.trim(), false, null);
  }

  function handlePickProfile(profileId) {
    runImport(profileChoice.uuid, true, profileId);
  }

  // Re-runs the whole import against another of the account's profiles, discarding the current
  // profile's picks - a different profile has different gear, so none of them carry over.
  function handleSwitchProfile(profileId) {
    if (profileId === rawImport?.profile?.profile_id) return;
    runImport(rawImport.uuid, true, profileId);
  }

  // The last username is filled in, selected so typing a new one replaces it.
  useEffect(() => {
    usernameRef.current?.select();
  }, []);

  // EntryScreen sends the typed username via router state - kick the import off immediately
  // instead of making the player retype it and press Import again. Landing's Loadouts button sends
  // `reopen`: straight back to the last import, or to the username form if there isn't one.
  useEffect(() => {
    if (autoRanRef.current) return;
    const last = location.state?.reopen ? loadLastImport() : null;
    if (!location.state?.username && !last) return;
    autoRanRef.current = true;
    if (!last) runImport(location.state.username.trim(), false, null);
    else if (last.raw) openReview(last.raw, last.picks);
    else runImport(last.uuid, true, last.profileId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const weaponCandidates = useMemo(
    () =>
      (rawImport?.weapons || []).map((summary) => {
        const ultimateId = Object.keys(summary.enchantments || {}).find((id) => isUltimateEnchant(id));
        return {
          item: resolveGearSummary(summary, itemData),
          location: summary.location,
          ultimateName: ultimateId ? titleCaseEnchantId(ultimateId) : null,
        };
      }),
    [rawImport, itemData],
  );
  const weaponPending = weaponCandidates.length > 0 && weaponChoice === null;
  const petCandidates = rawImport?.pets || [];
  // Pet items resolve against the same catalog David's Cloak/PetDetail already use - held item id
  // (raw.pets[i].heldItem) matches an itemData.petItems entry 1:1, no id remapping needed.
  const petHeldItem = (pet) => (pet.heldItem ? (itemData.petItems || []).find((i) => i.id === pet.heldItem) || null : null);
  const petHeldItemName = (pet) => {
    const petItem = petHeldItem(pet);
    return petItem ? formatItemName(petItem.name) : null;
  };
  const armorSource = pickSource(rawImport?.wardrobeSets, wardrobeChoice, rawImport?.armor);
  const equipmentSource = pickSource(rawImport?.wardrobeEquipmentSets, wardrobeEquipmentChoice, rawImport?.equipment);
  const loadouts = rawImport?.loadouts || [];
  const chosenLoadout = showWardrobes ? null : loadouts.find((l) => l.id === loadoutChoice) || null;
  const loadoutPending = !showWardrobes && !chosenLoadout;

  // 'loading' stays on this screen while a profile switch re-fetches, rather than dropping back to
  // the username form - the only way to reach 'loading' from here is the profile picker below.
  if ((status === 'reviewing' || status === 'loading') && rawImport) {
    return (
      <div className="min-h-screen flex flex-col items-center p-4">
        <PageHeader title="Review Import" />

        <div className="w-full max-w-[500px] flex flex-col gap-3">
          <div className={`${panel} p-4 flex flex-col gap-3`}>
            <div className="text-xs text-neutral-700 leading-snug">
              Accessory Power, attributes, levels, bank, collection, and other permanent upgrades are auto-imported.
            </div>

            {/* Defaults to whichever profile Hypixel reports as active; switching re-imports. Hidden
                for a single-profile account, where there is nothing to choose between. */}
            {(rawImport.profiles || []).length > 1 && (
              <div className="flex flex-col gap-1">
                <div className="text-[11px] font-bold text-black uppercase tracking-wide">Profile</div>
                <select
                  value={rawImport.profile?.profile_id || ''}
                  onChange={(e) => handleSwitchProfile(e.target.value)}
                  disabled={status === 'loading'}
                  className={`${panel} min-w-0 text-sm px-2 py-1.5 text-black cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed`}
                >
                  {rawImport.profiles.map((p) => (
                    <option key={p.profile_id} value={p.profile_id}>
                      {p.cute_name}
                      {p.game_mode ? ` (${p.game_mode})` : ''}
                      {p.selected ? ' - currently active' : ''}
                    </option>
                  ))}
                </select>
                {status === 'loading' && <div className="text-[11px] text-neutral-700 italic">Loading profile...</div>}
              </div>
            )}

            {loadouts.length > 0 && (
              <div className="flex flex-col gap-1">
                <div className="text-[11px] font-bold text-black uppercase tracking-wide">Loadouts</div>
                <div className={`flex flex-col gap-1 max-h-[22rem] overflow-y-auto p-0.5 ${showWardrobes ? 'opacity-50' : ''}`}>
                  {loadouts.map((l) => {
                    const on = !showWardrobes && loadoutChoice === l.id;
                    const pet = l.petIndex != null ? petCandidates[l.petIndex] : null;
                    const powerName = l.powerStone ? getPowerById(l.powerStone.toUpperCase())?.name : null;
                    return (
                      <button
                        key={l.id}
                        type="button"
                        onClick={() => {
                          setLoadoutChoice(l.id);
                          setShowWardrobes(false);
                        }}
                        className={`${optionButtonBase} justify-between flex-wrap sm:flex-nowrap ${on ? optionButtonOn : optionButtonOff}`}
                      >
                        {/* On a phone the nine icons leave the name no room, so they wrap under it. */}
                        <span className="flex flex-col min-w-0 basis-full sm:basis-auto">
                          <span className="truncate">{l.name}</span>
                          {powerName && <span className="text-[10px] opacity-80 truncate">{powerName}</span>}
                        </span>
                        <span className="flex items-center gap-2 shrink-0">
                          <WardrobeSetPreview
                            set={pickSource(rawImport.wardrobeSets, l.armorSetIndex, rawImport.armor) || {}}
                            slots={ARMOR_SLOTS}
                            itemData={itemData}
                          />
                          <WardrobeSetPreview
                            set={pickSource(rawImport.wardrobeEquipmentSets, l.equipmentSetIndex, rawImport.equipment) || {}}
                            slots={EQUIPMENT_SLOTS}
                            itemData={itemData}
                          />
                          {pet ? (
                            <span title={`${derivePetDisplayName(pet.type)} - Lvl ${pet.level}`}>
                              <WeaponIcon id={pet.type} material="BONE" alt={derivePetDisplayName(pet.type)} className="w-5 h-5 object-contain pixelated" />
                            </span>
                          ) : (
                            <span className="block w-5 h-5 bg-white/15" />
                          )}
                          {on && <span className="text-xs font-bold">✓</span>}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  aria-expanded={showWardrobes}
                  onClick={() => setShowWardrobes((v) => !v)}
                  className="self-start flex items-center gap-1.5 mt-1 text-xs font-bold text-black cursor-pointer hover:underline"
                >
                  <span aria-hidden="true">{showWardrobes ? '▾' : '▸'}</span>
                  Use Wardrobes instead
                </button>
              </div>
            )}

            {showWardrobes && (
              <>
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-[11px] font-bold text-black uppercase tracking-wide">Pet</div>
                    <div className="text-xs text-black min-w-0 truncate">
                      {typeof petChoice === 'number' && petCandidates[petChoice] ? (
                        <>
                          <span className="font-bold">{derivePetDisplayName(petCandidates[petChoice].type)}</span>
                          <span className="text-black/80"> Lvl {petCandidates[petChoice].level}</span>
                          {petHeldItemName(petCandidates[petChoice]) && (
                            <span className="font-bold text-[#7a4fb5]"> + {petHeldItemName(petCandidates[petChoice])}</span>
                          )}
                        </>
                      ) : (
                        <span className="text-black/70">None selected</span>
                      )}
                    </div>
                  </div>
                  {petCandidates.length === 0 ? (
                    <div className={`${optionButtonBase} ${optionButtonDisabled}`}>
                      <span className="italic">No pets found on this profile.</span>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-1.5">
                      <div className="grid grid-cols-[repeat(auto-fill,minmax(2.5rem,1fr))] gap-1">
                        {petCandidates.map((pet, i) => {
                          const name = derivePetDisplayName(pet.type);
                          return (
                            <button
                              key={i}
                              type="button"
                              title={`${name} - Lvl ${pet.level}${petHeldItemName(pet) ? ` - ${petHeldItemName(pet)}` : ''}${pet.active ? ' (equipped)' : ''}`}
                              onClick={() => setPetChoice(i)}
                              className={`${petTileBase} ${petChoice === i ? petTileOn : petTileOff}`}
                            >
                              <WeaponIcon id={pet.type} material="BONE" alt={name} className="w-[70%] h-[70%] object-contain pixelated" />
                              {pet.active && (
                                <span className="absolute -top-1 -left-1 text-[10px] leading-none drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)]">★</span>
                              )}
                              {/* The held pet item, on the tile rather than only in the hover title:
                                  which pets carry a Textbook or a Relic is the thing you are scanning
                                  for, and a 40px icon grid gives no other clue. */}
                              {petHeldItem(pet) && (
                                <WeaponIcon
                                  id={petHeldItem(pet).id}
                                  material={petHeldItem(pet).material}
                                  alt=""
                                  className="absolute -bottom-1 -left-1 w-4 h-4 object-contain pixelated drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)]"
                                />
                              )}
                              {petChoice === i && (
                                <span className="absolute -bottom-1 -right-1 text-[10px] font-bold leading-none text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)]">
                                  ✓
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                      <button
                        type="button"
                        onClick={() => setPetChoice(SKIP_PET)}
                        className={`${optionButtonBase} justify-between ${petChoice === SKIP_PET ? optionButtonOn : optionButtonOff}`}
                      >
                        <span className="italic">Don't import a pet</span>
                        {petChoice === SKIP_PET && <span className="shrink-0 text-xs font-bold">✓</span>}
                      </button>
                    </div>
                  )}
                </div>

                <WardrobeSourcePicker
                  label="Armor Source"
                  sets={rawImport.wardrobeSets}
                  slots={ARMOR_SLOTS}
                  itemData={itemData}
                  choice={wardrobeChoice}
                  onChange={handleWardrobeChoice}
                />

                <div className="flex flex-col gap-1">
                  <div className="text-[11px] font-bold text-black uppercase tracking-wide">Armor</div>
                  {ARMOR_SLOTS.map((slot) => (
                    <GearRow
                      key={slot}
                      item={resolveGearSummary(armorSource?.[slot], itemData)}
                      checked={includedSlots.has(slot)}
                      onToggle={() => toggleSlot(slot)}
                    />
                  ))}
                </div>

                <WardrobeSourcePicker
                  label="Equipment Source"
                  sets={rawImport.wardrobeEquipmentSets}
                  slots={EQUIPMENT_SLOTS}
                  itemData={itemData}
                  choice={wardrobeEquipmentChoice}
                  onChange={handleWardrobeEquipmentChoice}
                />

                <div className="flex flex-col gap-1">
                  <div className="text-[11px] font-bold text-black uppercase tracking-wide">Equipment</div>
                  {EQUIPMENT_SLOTS.map((slot) => (
                    <GearRow
                      key={slot}
                      item={resolveGearSummary(equipmentSource?.[slot], itemData)}
                      checked={includedSlots.has(slot)}
                      onToggle={() => toggleSlot(slot)}
                    />
                  ))}
                </div>
              </>
            )}

            {/* Loadouts carry no weapon, so this is picked on its own in either mode. */}
            <div className="flex flex-col gap-1.5 p-2 bg-[#ffaa00]/20 outline outline-[3px] outline-[#ffaa00]">
              <div className="text-sm font-bold text-black">Your Weapons</div>
              {weaponCandidates.length === 0 ? (
                <div className={`${optionButtonBase} ${optionButtonDisabled}`}>
                  <span className="italic">No weapon found in inventory.</span>
                </div>
              ) : (
                <div className="flex flex-col gap-1">
                  {weaponCandidates.map(({ item, location, ultimateName }, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => setWeaponChoice(i)}
                      className={`${optionButtonBase} justify-between ${weaponChoice === i ? optionButtonOn : optionButtonOff}`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        {item ? (
                          <>
                            <WeaponIcon
                              id={item.id}
                              material={item.material}
                              alt={item.name}
                              className="w-5 h-5 object-contain pixelated shrink-0"
                              color={item.color}
                            />
                            <span className="truncate">
                              {formatItemName(item.name)}
                              {ultimateName && ` - ${ultimateName}`}
                            </span>
                          </>
                        ) : (
                          <span className="italic truncate">Unknown item (not in current catalog)</span>
                        )}
                      </span>
                      <span className="shrink-0 flex items-center gap-1.5">
                        <span className="text-[10px] opacity-80">{location}</span>
                        {weaponChoice === i && <span className="text-xs font-bold">✓</span>}
                      </span>
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setWeaponChoice(SKIP_WEAPON)}
                    className={`${optionButtonBase} justify-between ${weaponChoice === SKIP_WEAPON ? optionButtonOn : optionButtonOff}`}
                  >
                    <span className="italic">Don't import a weapon</span>
                    {weaponChoice === SKIP_WEAPON && <span className="shrink-0 text-xs font-bold">✓</span>}
                  </button>
                </div>
              )}
            </div>

            {error && <div className="text-xs text-red-700 font-bold">{error}</div>}

            <div className="flex gap-2 mt-1">
              <button
                type="button"
                onClick={() => {
                  if (location.state?.reopen) {
                    navigate('/');
                    return;
                  }
                  setRawImport(null);
                  setStatus('idle');
                }}
                className="px-4 py-2 text-sm font-bold text-black bg-neutral-300 hover:brightness-95 transition-[filter] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmImport}
                disabled={weaponPending || loadoutPending}
                className="flex-1 px-4 py-2 text-sm font-bold text-white bg-[#3a8f3a] border-[3px] border-t-[#6fd66f] border-l-[#6fd66f] border-b-[#1f4f1f] border-r-[#1f4f1f] outline outline-2 outline-black hover:brightness-110 transition-[filter] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {loadoutPending ? 'Pick a loadout above' : weaponPending ? 'Pick a weapon option above' : 'Import'}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col items-center p-4">
      <PageHeader title="Import from Hypixel" />

      <div className="w-full max-w-[500px] flex flex-col gap-3">
        <div className={`${panel} p-4 flex flex-col gap-3`}>
          <div className="text-xs text-neutral-700 font-bold leading-snug">
            Imports your loadouts, weapons, wardrobe, pet list, Accessory Power,
            attribute/skill levels, and bank/collection from API.
          </div>

          {status !== 'picking-profile' && (
            <form onSubmit={handleSubmit} className="flex gap-2">
              <input
                type="text"
                autoFocus
                ref={usernameRef}
                placeholder="Minecraft username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                disabled={status === 'loading'}
                className="flex-1 min-w-0 text-sm px-2.5 py-2 bg-black text-white border-2 border-neutral-700 outline-none focus:border-neutral-400"
              />
              <button
                type="submit"
                disabled={status === 'loading' || !username.trim()}
                className="text-sm font-bold px-3 py-2 bg-neutral-800 text-white hover:brightness-125 transition-[filter] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {status === 'loading' ? 'Loading...' : 'Import'}
              </button>
            </form>
          )}

          {error && <div className="text-xs text-red-700 font-bold">{error}</div>}

          {status === 'picking-profile' && profileChoice && (
            <div className="flex flex-col gap-1.5">
              <div className="text-xs text-black font-bold">
                {profileChoice.username} has multiple SkyBlock profiles - pick one:
              </div>
              {profileChoice.profiles.map((p) => (
                <button
                  key={p.profile_id}
                  onClick={() => handlePickProfile(p.profile_id)}
                  disabled={status === 'loading'}
                  className="text-left text-sm px-3 py-2 bg-neutral-800 text-white hover:brightness-125 transition-[filter] cursor-pointer disabled:opacity-40"
                >
                  {p.cute_name}
                  {p.game_mode ? ` (${p.game_mode})` : ''}
                  {p.selected ? ' - currently active' : ''}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
