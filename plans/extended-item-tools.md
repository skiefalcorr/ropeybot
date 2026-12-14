# LLM tools for extended items (TYPED first, MODULAR as bonus)

## Goal

Give the LLM-driven bot the ability to **configure** extended items it already put on a
character, not just add/remove them. Priority: `ExtendedArchetype.TYPED` (the majority,
straightforward). `MODULAR` is an optional bonus phase.

## What already exists (recon)

| Thing | Where | Notes |
|---|---|---|
| `ExtendedItem.SetType(name)` | [`src/item.ts:283`](../src/item.ts) | TYPED only. Validates `Options[].Name`, writes `Property.TypeRecord = { typed: idx }`, `Object.assign(Property, option.Property)`, unions `Effect`, runs `fixupAllowActivePose()`, then `queueUpdate()` → `updateCharacterItem` (real WCE traffic). Throws on bad name/archetype. |
| `ExtendedItem.SetText(text)` | [`src/item.ts:273`](../src/item.ts) | Writes `Property.Text/Text2/Text3` (plaque/name tags). |
| `ExtendedItem.Type` getter | [`src/item.ts:269`](../src/item.ts) | Reads legacy `Property.Type`, **not** `TypeRecord` — not usable as "current option". |
| `resolveExtendedAsset()` | [`src/item.ts:243`](../src/item.ts) | Follows `CopyConfig` chains. **Private** — needs to be exposed or reimplemented. |
| `getExtendedAssetDef()` | [`src/item.ts:388`](../src/item.ts) | Exported, but does **not** resolve `CopyConfig`. |
| Extended configs | [`src/bcdata/Female3DCGExtended.ts:220`](../src/bcdata/Female3DCGExtended.ts) | `AssetFemale3DCGExtended[group][asset] = { Archetype, Options \| Modules, CopyConfig, ChangeWhenLocked, BaselineProperty, ScriptHooks... }` |
| Types | [`src/bcdata/Female3DCG_Types.d.ts:1135-1317`](../src/bcdata/Female3DCG_Types.d.ts) | `TypedItemConfig`, `ModularItemModuleConfig`, `ModularItemOptionConfig` |
| Tool plumbing | [`bin/llm/tools/shared.ts`](../bin/llm/tools/shared.ts), [`bin/llm/tools/index.ts:45`](../bin/llm/tools/index.ts) | `def()`, gates, `lookup`, `history: "action"` |
| Catalog deep import | [`bin/llm/tools/catalog.ts:19`](../bin/llm/tools/catalog.ts) | `bc-bot/dist/bcdata/female3DCG.js` — same trick works for `Female3DCGExtended.js` |
| Prior art for extended props | [`bin/llm/tools/modification/setVibrator.ts:163`](../bin/llm/tools/modification/setVibrator.ts) | already calls `item.Extended.SetType()` for vibrating items |

## Wire format (what the server/client actually reads)

- TYPED: `Property.TypeRecord = { typed: <optionIndex> }` + the option's `Property` merged in.
- MODULAR: `Property.TypeRecord = { <moduleKey>: <optionIndex>, ... }` (option name = `Key + index`).
- Missing `TypeRecord` ⇒ option index 0.
- Client draws layers purely from `TypeRecord`, so setting it correctly is what makes the
  visual change happen. `Action` chat messages are cosmetic only.

## Design decisions

1. **Reuse `ExtendedItem.SetType()`** for TYPED instead of hand-rolling property writes — it
   already does validation, `TypeRecord`, effect union and pose fixup.
2. **Do not send an `Action` chat message** for type changes. The appearance update already
   propagates; a synthetic `ActionUse` would read as "item applied again" and confuse the
   bot's own action parsing in [`bin/games/llm.ts:801`](../bin/games/llm.ts). The tool result
   string (with `history: "action"`) is enough for the model's memory.
3. **Discovery must be cheap.** Never dump all 24.6k lines of configs into the prompt. The
   lookup tool answers per item ("what options does *this worn item* have"), mirroring how
   `listItems`/`listClothing` work.
4. **Local structural types** in the tool layer (like `CatalogGroup` in `catalog.ts`), so we
   do not depend on ambient `Female3DCG_Types.d.ts` from `bin/`.
5. **Guard rails**: refuse if the item is locked and `ChangeWhenLocked === false`; refuse
   options that belong to nested sub-screens (`HasSubscreen`, nested `ArchetypeConfig`).

## Proposed tools

### 1. `listExtendedOptions` (lookup)

Input: `memberNumber` + `group` (asset inferred from what is worn), optional `asset` override.
Output: archetype, current option, and the option list:
- TYPED → `Name`, plus `Difficulty`, `BondageLevel`, `Effect`, notable `Property` keys.
- MODULAR → per module: `Name (key)`, options as `key+index` with their effects.
Errors return the valid option names, so the model can self-correct in the same turn.

### 2. `setExtendedType` (action, TYPED)

Input: `memberNumber`, `group`, `option` (exact `Options[].Name`).
Flow: find character → gates → `InventoryGet(group)` → resolve extended config (with
`CopyConfig`) → assert `Archetype === "typed"` → validate option exists → lock check →
`item.Extended.SetType(option)` → return `before → after`.
On invalid option: return the allowed names instead of a bare error.

### 3. `addItem` upgrade (small)

Optional `extendedType` param: after applying the item, call `SetType()` so the bot can put on
`ItemTorso:HempRopeHarness` as `Star` in one call. Keeps the model from needing two round trips.

### 4. Discovery hints in `listItems` / `listClothing`

Append `[ext:typed]` / `[ext:modular]` markers and add an `extendedOnly` filter, so the model
knows which items are configurable at all.

### 5. Prompt hints

Add one line to the system prompt in [`bin/llm/context.ts:327`](../bin/llm/context.ts) telling
the model that extended items have options discoverable via `listExtendedOptions`.

### 6. Room-state snapshot shows extended state (required)

[`describeCharacter`](../bin/llm/context.ts) renders the `wearing:` block and
[`describeRestraints`](../bin/llm/context.ts) renders the `items:` block on **every turn for
every character**. Both already annotate vibrators as `[vibe:High]`, so extended state slots
in the same shape:

- `ItemTorso:HempRopeHarness[Star]` — TYPED, selected option name
- `ItemNeckRestraints:PetPost[l2,s3,m1]` — MODULAR, non-default module selections only

Rules to keep the prompt lean and signal-dense:
- Only annotate **Item and Clothing groups**; skip `Body*` / markings / cosmetic groups whose
  "options" are body-shape or decoration variants the model cannot act on.
- Skip items whose resolved config has a single option (nothing to configure).
- MODULAR: omit keys at index 0 (the default) so a plain item reads unannotated.
- Read the current selection from `Property.TypeRecord` (TYPED → `typed`, MODULAR → module
  `Key`), falling back to `Property.Type` (legacy string name) and then to option index 0.

Performance: the snapshot path is hot (turns × characters × ~25 slots). The extended index
must be **precomputed once at import** in `extended/shared.ts` — a `Map<"group:asset", {
archetype, options, modules, changeWhenLocked }>` with `CopyConfig` chains already flattened
and cycle-guarded. Lookup is then O(1) per slot, no config walking at render time.

## Robustness fix in src/item.ts

The [`ExtendedItem` constructor](../src/item.ts) throws a bare `new Error()` when the asset has
`Extended: true` in `female3DCG.js` but no entry in `AssetFemale3DCGExtended`. That exception
propagates out of `API_AppearanceItem`'s constructor, so `InventoryGet` — and therefore the
whole room-state snapshot — would take down the turn. Make the resolution defensive: log once
and leave `_extendedItem` undefined instead of throwing.

## Bonus phase (MODULAR)

`setExtendedModule(memberNumber, group, module, option)` where `module` is the module `Key`
and `option` is the index (or `key+index` string). Requires a new property builder in
`src/item.ts`:
`BaselineProperty` + merged `Property` of every selected module option, summed `Difficulty`,
unioned `Effect/Hide/Block/AllowActivity`, `OverrideHeight` by priority, then
`TypeRecord = { ...existing, [key]: index }`.
Risk: BC's client merge rules are subtle, and WCE validates appearance — a wrong merge can get
the whole update rejected. Mitigation: restrict to modules without `HasSubscreen`/nested
archetypes, keep it behind its own tool so it can be denied via `deniedTools`.

Optional extra: `setExtendedText` for plaque/name-tag sub-screens (e.g. `PetPost` `Txt`
module) using the existing `ExtendedItem.SetText()`.

## Implemented deviations from this plan

Two assumptions in the original plan turned out to be wrong once the client source was read.

### 1. The `Extended` catalog flag is not the gate

The plan assumed bc-bot's `if (def.Extended)` check was correct and only needed to be made
robust. It is not: 233 of the 795 extended configs belong to assets that are **not** flagged
`Extended` in `Female3DCG.js` (`ClothOuter:Jacket`, `Cloth:Swimsuit1`, `ItemTorso2:*` harnesses,
most `TailStraps`). The client does not care about that flag — `TypedItemRegister` and
`ModularItemRegister` set `Asset.Extended = true` themselves whenever a config exists
(`TypedItem.js:78`, `ModularItem.js:898`).

So bc-bot was silently refusing to build extended state for those items. `API_AppearanceItem`
now attaches `ExtendedItem` whenever `resolveExtendedAsset()` returns a config, which matches
the game. The defensive try/catch is kept for genuinely missing/broken configs.

### 2. Stale-property clearing had to become a real property diff

The plan proposed "clear keys the previous option declared and the new one does not, keep the
`Effect` union". That is still not what the game does, and it breaks in two ways:

- `Difficulty` and `HeightModifier` are **additive**. The client subtracts the previous option's
  value and adds the new one (`PropertyDifference`/`PropertyUnion` in `Property.js`). A naive
  union inflates them across repeated switches, and effects such as `CrotchRope` accumulate
  instead of being removed when the option that granted them is left.
- Keys listed in `BaselineProperty` must **not** be removed; the client strips them from the
  previous option before diffing. Only three typed options clash with their baseline
  (`ItemBreast:ForbiddenChastityBra` and its `ShockLevel`), so this is a narrow but real trap.

`SetType` now ports the client sequence exactly: subtract the previous option's properties
(skipping `BaselineProperty` keys), union the new option's, then write `TypeRecord` and
re-assert the `Lock` effect.

One asymmetry is deliberately preserved: the client can always subtract the previous option
because applying an item runs its init and writes option 0's properties. bc-bot's `AddItem`
does not, so a freshly added item has an empty `Property`. Subtracting option 0 there would
drive `Difficulty` negative and strip effects the item never had, so the removal pass only runs
when a selection was actually recorded in `TypeRecord`/`Type`.

### Also corrected mid-implementation

`wired`/`configurable` were briefly modelled as "has a config AND is flagged `Extended`". That
concept only existed because of the wrong gate above and was removed; `configurable` now simply
means "has more than one option to choose between".

## Flow

```mermaid
flowchart TD
    A[LLM wants to configure an item] --> B[InventoryGet group]
    B --> C[resolveExtendedAsset with CopyConfig]
    C --> D{Archetype}
    D -->|typed| E[listExtendedOptions: show Options Name]
    D -->|modular| F[listExtendedOptions: show Modules key]
    E --> G[setExtendedType option]
    G --> H[ExtendedItem.SetType]
    H --> I[Property + TypeRecord typed idx]
    I --> J[queueUpdate -> updateCharacterItem -> WCE]
    F --> K[setExtendedModule bonus]
    K --> L[rebuild TypeRecord per module key]
    L --> J
```

## Files to touch

- new `bin/llm/tools/extended/shared.ts` — config resolution (`CopyConfig` + cycle guard),
  option formatting, current-option readout, lock/`ChangeWhenLocked` checks
- new `bin/llm/tools/extended/listExtendedOptions.ts`
- new `bin/llm/tools/extended/setExtendedType.ts`
- edit `bin/llm/tools/catalog.ts` — import `AssetFemale3DCGExtended`, build extended index
- edit `bin/llm/tools/items/addItem.ts` — optional `extendedType`
- edit `bin/llm/tools/discovery/listItems.ts`, `listClothing.ts` — `[ext:*]` markers + `extendedOnly`
- edit `bin/llm/tools/index.ts` — register tools
- edit `bin/llm/context.ts` — prompt hint
- edit `src/item.ts` — export `resolveExtendedAsset`, stale-property reconciliation
- bonus: `bin/llm/tools/extended/setExtendedModule.ts` + modular property builder in `src/item.ts`

## Verification

- `npm run types` (tsc for `bin/`), `npm run compile:bc-bot` (tsc for `src/` → `dist/`)
- manual: put `ItemTorso:HempRopeHarness` on the bot, `listExtendedOptions`, then
  `setExtendedType` to `Star` / `Unity` and confirm the client renders the new layer set
- negative cases: wrong option name (returns valid list), locked item with
  `ChangeWhenLocked: false`, non-extended item, MODULAR item passed to `setExtendedType`
