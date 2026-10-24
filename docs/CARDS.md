# Deal Empire card reference

The source of truth for card names, printed wording, values, and mock images. The rules are
implemented in `src/engine/` and summarized in the README
["Rules engine"](../README.md#rules-engine-srcengine) section; the catalogue the server ships is
`src/engine/catalogue/` (served by `GET /api/v1/catalogue`).

> **Internal only.** The "Monopoly Deal equivalent" column exists so the team can sanity-check
> coverage against the genre's standard deck. Never ship those names, or any Hasbro name, logo,
> character, or artwork, in the apps, store listings, marketing, or code.

## Conventions

| Topic          | Rule                                                                                                                                                                                                                                                                          |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Currency       | **Mynt**, written as the number followed by **M** with no space: `1M`, `5M`, `10M`. Never `$`, `Cr`, or `Credits`.                                                                                                                                                            |
| Mascot         | **Felix**, a red fox in an emerald suit, gold tie, and round gold glasses. Never a top hat, moustache, or tailcoat.                                                                                                                                                           |
| Railroad       | Our **Black** district: **Transit Lines**.                                                                                                                                                                                                                                    |
| Utility        | Our **Light Green** district: **Power & Water**.                                                                                                                                                                                                                              |
| Art files      | Transparent PNG masters in `Frontend/design/cards/deck/` and `Application/design/cards/deck/`, named by the catalogue `art` key (e.g. `wild-power-water-transit-lines.png`). Shipped 420px WebP copies live in `Frontend/public/cards/deck/` and `Application/assets/cards/`. |
| Unique designs | 58 card faces (28 of them property designs, one per street); 106 cards in the deck (see counts below).                                                                                                                                                                        |

## Action cards (10 designs, 34 cards)

| Mock file                          | Card name        | Printed wording                                             | Value | Count | Monopoly Deal equivalent |
| ---------------------------------- | ---------------- | ----------------------------------------------------------- | ----- | ----- | ------------------------ |
| `Hostile Takeover Action Card.png` | Hostile Takeover | Take a full set from any player.                            | 5M    | 2     | Deal Breaker             |
| `Veto Action Card.png`             | Veto             | Cancel an action played against you.                        | 4M    | 3     | Just Say No              |
| `Quick Grab Action Card.png`       | Quick Grab       | Take one property not in a full set.                        | 3M    | 3     | Sly Deal                 |
| `Swap Meet Action Card.png`        | Swap Meet        | Swap one property with another player. Not from a full set. | 3M    | 3     | Forced Deal              |
| `Collect Dues Action Card.png`     | Collect Dues     | One player of your choice pays you 5M.                      | 3M    | 3     | Debt Collector           |
| `Block Party Action Card.png`      | Block Party      | Every other player pays you 2M.                             | 2M    | 3     | It's My Birthday         |
| `Windfall Action Card.png`         | Windfall         | Draw 2 cards.                                               | 1M    | 10    | Pass Go                  |
| `Storefront Action Card.png`       | Storefront       | Add to a full set: +3M rent.                                | 3M    | 3     | House                    |
| `Skyscraper Action Card.png`       | Skyscraper       | Add to a full set with a Storefront: +4M rent.              | 4M    | 2     | Hotel                    |
| `Rent Surge Action Card.png`       | Rent Surge       | Play with a rent card to double the rent.                   | 1M    | 2     | Double the Rent          |

## Property cards (28 designs, 28 cards)

Each property has its own face, `prop-<district>-<street-slug>` (e.g. `prop-harbor-lane-lantern-pier`).
The mock files below are per-district design references.

| Mock file                       | District          | Properties                                      | Value | Rent (1 / 2 / 3 / 4 cards) | Count | Monopoly Deal equivalent |
| ------------------------------- | ----------------- | ----------------------------------------------- | ----- | -------------------------- | ----- | ------------------------ |
| `Brown Property Card.png`       | Harbor Lane       | Dockside Walk, Lantern Pier                     | 1M    | 1M / 3M                    | 2     | Brown                    |
| `Light Blue Property Card.png`  | Sky Terrace       | Cloudview Avenue, Skylark Street, Aurora Way    | 1M    | 1M / 2M / 4M               | 3     | Light Blue               |
| `Purple Property Card.png`      | Blossom Row       | Petal Lane, Orchid Mews, Sakura Close           | 2M    | 1M / 3M / 4M               | 3     | Purple                   |
| `Orange Property Card.png`      | Ember Quarter     | Copper Street, Forge Alley, Saffron Square      | 2M    | 2M / 3M / 5M               | 3     | Orange                   |
| `Red Property Card.png`         | Crimson Plaza     | Ruby Boulevard, Cardinal Court, Scarlet Gate    | 3M    | 2M / 4M / 6M               | 3     | Red                      |
| `Yellow Property Card.png`      | Sunbeam Court     | Marigold Drive, Honeycomb Road, Goldleaf Row    | 3M    | 2M / 4M / 7M               | 3     | Yellow                   |
| `Green Property Card.png`       | Evergreen Heights | Fern Hill, Cedar Rise, Juniper Park             | 4M    | 3M / 5M / 7M               | 3     | Green                    |
| `Dark Blue Property Card.png`   | Midnight Bay      | Starlight Quay, Sapphire Point                  | 4M    | 4M / 8M                    | 2     | Dark Blue                |
| `Black Property Card.png`       | Transit Lines     | Metro Line, Harbor Ferry, Skyrail, Freight Yard | 2M    | 1M / 2M / 3M / 5M          | 4     | Railroad                 |
| `Light Green Property Card.png` | Power & Water     | Solar Works, Reservoir                          | 2M    | 1M / 3M                    | 2     | Utility                  |

Printed wording: property name, district name, "BANK VALUE", and a rent ladder ("1 PROPERTY",
"2 PROPERTIES", "3 PROPERTIES", "FULL SET").

## Property wild cards (8 designs, 11 cards)

Twin Wild wording: "PROPERTY", "TWIN WILD", "(Use card either way up.)", then each half's rent
ladder. The first color is the top half; the second is printed upside down.

| Mock file                         | Card name     | Districts                                                                               | Value | Count | Monopoly Deal equivalent     |
| --------------------------------- | ------------- | --------------------------------------------------------------------------------------- | ----- | ----- | ---------------------------- |
| `Purple Orange Wild Card.png`     | Twin Wild     | Blossom Row / Ember Quarter                                                             | 2M    | 2     | Purple and Orange            |
| `Light Blue Brown Wild Card.png`  | Twin Wild     | Sky Terrace / Harbor Lane                                                               | 1M    | 1     | Light Blue and Brown         |
| `Black Light Blue Wild Card.png`  | Twin Wild     | Transit Lines / Sky Terrace                                                             | 4M    | 1     | Light Blue and Railroad      |
| `Dark Blue Green Wild Card.png`   | Twin Wild     | Midnight Bay / Evergreen Heights                                                        | 4M    | 1     | Dark Blue and Green          |
| `Black Green Wild Card.png`       | Twin Wild     | Transit Lines / Evergreen Heights                                                       | 4M    | 1     | Railroad and Green           |
| `Yellow Red Wild Card.png`        | Twin Wild     | Sunbeam Court / Crimson Plaza                                                           | 3M    | 2     | Red and Yellow               |
| `Light Green Black Wild Card.png` | Twin Wild     | Power & Water / Transit Lines                                                           | 2M    | 1     | Utility and Railroad         |
| `Spectrum Wild Card.png`          | Spectrum Wild | Any district. Printed: "Use as part of any property set. This card has no money value." | none  | 2     | 10-Color Multicolor Wildcard |

## Rent cards (6 designs, 13 cards)

| Mock file                         | Card name     | Printed wording                                                    | Districts                        | Value | Count | Monopoly Deal equivalent  |
| --------------------------------- | ------------- | ------------------------------------------------------------------ | -------------------------------- | ----- | ----- | ------------------------- |
| `Purple Orange Rent Card.png`     | Twin Rent     | All other players pay you rent for one of these districts.         | Blossom Row / Ember Quarter      | 1M    | 2     | Purple and Orange Rent    |
| `Black Light Green Rent Card.png` | Twin Rent     | All other players pay you rent for one of these districts.         | Transit Lines / Power & Water    | 1M    | 2     | Railroad and Utility Rent |
| `Green Dark Blue Rent Card.png`   | Twin Rent     | All other players pay you rent for one of these districts.         | Evergreen Heights / Midnight Bay | 1M    | 2     | Green and Dark Blue Rent  |
| `Brown Light Blue Rent Card.png`  | Twin Rent     | All other players pay you rent for one of these districts.         | Harbor Lane / Sky Terrace        | 1M    | 2     | Brown and Light Blue Rent |
| `Red Yellow Rent Card.png`        | Twin Rent     | All other players pay you rent for one of these districts.         | Crimson Plaza / Sunbeam Court    | 1M    | 2     | Red and Yellow Rent       |
| `Citywide Rent Card.png`          | Citywide Rent | One player of your choice pays you rent for one of your districts. | Any one of your districts        | 3M    | 3     | 10-Color Wild Rent        |

## Money cards (6 designs, 20 cards)

Printed wording: the value in the corner circle and, in the bottom panel, the label "MYNT" above
the value.

| Mock file            | Card name  | Value | Count | Monopoly Deal equivalent |
| -------------------- | ---------- | ----- | ----- | ------------------------ |
| `1M Money Card.png`  | Mynt note  | 1M    | 6     | $1M                      |
| `2M Money Card.png`  | Mynt note  | 2M    | 5     | $2M                      |
| `3M Money Card.png`  | Mynt note  | 3M    | 3     | $3M                      |
| `4M Money Card.png`  | Mynt note  | 4M    | 3     | $4M                      |
| `5M Money Card.png`  | Mynt note  | 5M    | 2     | $5M                      |
| `10M Money Card.png` | Mynt vault | 10M   | 1     | $10M                     |

## Totals

| Category      | Designs | Cards   |
| ------------- | ------- | ------- |
| Action        | 10      | 34      |
| Property      | 28      | 28      |
| Property wild | 8       | 11      |
| Rent          | 6       | 13      |
| Money         | 6       | 20      |
| **Total**     | **58**  | **106** |
