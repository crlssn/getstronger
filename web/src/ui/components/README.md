# The design system

Everything in this directory is shared, generic, and safe to use on any screen.
Nothing in it knows what a workout, a routine or an exercise is.

`ui/` has three layers, and the layer a file lives in is the answer to "may I
reuse this?":

| Directory       | What lives there                                     | Reusable        |
| --------------- | ---------------------------------------------------- | --------------- |
| `ui/components` | The design system. Generic, catalogued, domain-free. | Anywhere        |
| `ui/shell`      | App chrome — the nav bars, the banners, the toaster. | Rendered once   |
| `ui/features`   | Domain widgets — workout cards, charts, the streak.  | Within a domain |

The arrow points one way, with one exception: a component pinned to an edge of
the screen has to know what is already there. `--tab-bar-height` is that, and
the only one — the shell publishes it, 4.5rem where a tab bar is drawn and 0
where the screen has given it up. A component reads it and falls back to 0,
because a shell that has not said is a shell with nothing to clear.
`shellTokens.spec.ts` fails on a component that guesses instead.

`catalogue.spec.ts` fails if a component here is missing from this file, if this
file describes one that no longer exists, or if one has no spec. That is what
makes the rule in [`web/CLAUDE.md`](../../../CLAUDE.md) — a new pattern is added
to the system before the screen that needed it — enforceable rather than
aspirational.

## Choosing

| You need                       | Use                                                |
| ------------------------------ | -------------------------------------------------- |
| Anything a user taps           | `<AppButton>` — or `<AppIconButton>` for icon-only |
| A reaction, with its count     | `<AppReactionButton>`                              |
| A text field                   | `<AppInput>` / `<AppTextarea>`                     |
| A number or a duration         | `<AppNumberField>` / `<AppDurationInput>`          |
| A date and time                | `<AppDatetimeField>`                               |
| A duration nudged in steps     | `<AppDurationStepper>`                             |
| A count nudged in steps        | `<AppStepper>`                                     |
| On or off                      | `<AppSwitch>`                                      |
| A field the user searches with | `<AppSearchField>`                                 |
| The next page of a list        | `<AppLoadMore>`                                    |
| A screen's title block         | `<AppPageHeader>`                                  |
| A form's pinned submit         | `<AppFormFooter>`                                  |
| A value a row can unfold       | `<AppValueChip>`                                   |
| A status pill beside a title   | `<AppChip>`                                        |
| A number with a name and unit  | `<AppStat>`                                        |
| A row not yet seen             | `<AppUnreadDot>`                                   |
| A panel around content         | `<AppCard>`, or the `card` utility inside a module |
| Panels swiped one at a time    | `<AppCarousel>`                                    |
| Rows of things                 | `<AppList>` + `<AppListRow>`                       |
| A row that is one tap          | `<AppOptionRow>`                                   |
| A setting changed where it is  | `<AppPreferenceRow>`                               |
| Nothing to show yet            | `<AppEmptyState>`                                  |
| One section of it empty        | `<AppEmptyInline>`                                 |
| A fetch that failed            | `<AppErrorState>`                                  |
| An action that failed          | `<AppInlineError>`                                 |
| Waiting for the API            | `<AppSkeleton>`                                    |
| A modal decision or a picker   | `<AppSheet>` + `<SheetAction>`                     |
| One of a few choices           | `<AppSegmented>` / `<AppSegmentedNav>`             |
| A setting cycled where it is   | `<AppCycleButton>`                                 |
| A menu behind a ⋯              | `<DropdownButton>`                                 |
| A link that leaves the app     | `<AppExternalLink>`                                |

Two things this catalogue is also the rule for. **Navigation is a component,
not an anchor**: `<AppButton type="link">` is a button that goes somewhere and
`<AppListRow to>` is a row that does, so a screen never writes a bare `<a>` any
more than it writes a bare `<button>`; a link that leaves the app is
`<AppExternalLink>`, and lint rejects an absolute `href` anywhere else. And **emoji are allowed, sparingly** — a
leading tile on a row, never inside a sentence, always `aria-hidden` with the
meaning carried in the row's `meta` text.

## Actions

### `<AppButton>`

Every tappable thing that is not an icon on its own. Four roles, not six
colours: `primary` (ink fill), `secondary` (white with an ink border), `ghost`
(text only) and `destructive` (danger text, never a red fill). `type="link"`
renders a router link with the same shape, so "go somewhere" and "do something"
look alike without a screen restyling an anchor.

`size` picks the height from the control scale: `md` (48px, the default), `sm`
(44px, the tap-target floor) or `lg` (56px, a form's submit). `inline` is `sm`'s
height with the type of the copy it sits beside, for a quiet action inside a
line of text — it keeps the tap target and gives up only the weight that made it
read as that line's heading. Buttons are full-width by default because most of
them are; `width="auto"` shrinks one to its content.

### `<AppIconButton>`

A button whose whole label is its icon, so `label` is required and becomes the
`aria-label`. `tone` is `default`, `raised` (the white square, for a control
with nothing around it to say it is one — the home search, the overflow menu,
the notification bell), `strong` (filled ink) or `danger`. Anything with
visible text belongs in `<AppButton>` instead.

### `<AppReactionButton>`

An icon and a count that turn on and off together, for the lightest thing one
person can say to another. `pressed` is carried as `aria-pressed` rather than
by the fill alone, and `label` says what a tap would do and the count it would
move — a bare number beside an icon says neither.

### `<AppCycleButton>`

A pill that steps to its next value each time it is tapped, for a setting of
two or three values that has to change mid-activity — one hand, no sheet, no
slider. The value rides on the control, so reading it and changing it are the
same glance, and `label` says both the value now and that a tap changes it.
`active` is what a glance reads: filled while the setting is doing something,
a quiet surface while it is not. Reach for `<AppSegmented>` wherever there is
room to show every choice at once.

### `<ActionButton>`

The single action a screen may put in the header beside its title, driven by
the `actionButton` store. Screens reach it through the store rather than by
rendering it.

### `<AppOptionalAction>`

One quiet affordance for every optional addition — "add a note", "add a tag",
"new group". Dashed, because what it adds is another one of the thing above it
and the control is not yet anything itself. Findable when looked for, never
competing with the page's primary action.

### `<AppFormFooter>`

A form's primary action, pinned above the tab bar instead of parked at the
bottom of the scroll where a long form hides it. It stands down while the
on-screen keyboard is up — a bar floating on the keyboard covers the field being
typed into — and leaves a spacer behind either way, so the page does not jump as
the keyboard comes and goes. It sits on `--tab-bar-height`, so it clears what
the shell says is there rather than what this app happens to draw. `hint` names what a disabled submit is waiting for;
`error` says why the last submit failed, rendered as an `<AppInlineError>` in
the same full-width row.

### `<AppLoadMore>`

The button under a paginated list. It carries its own label, its own busy
state, and the one appearance a "show more" has anywhere in the app. Prefer
`<AppList onFetch>`, which scrolls the next page in without a button at all;
reach for this when a list is not an `<AppList>`.

### `<PageNavAction>`

Renders its children into the top nav bar's action slot. Nothing happens on a
screen with no nav bar above it, which is what lets a screen offer an action
without knowing which shell it was opened in.

### `<AppExternalLink>`

The one way out of the app: an `https:`, `mailto:` or `tel:` link, inline in
the sentence that names it. In the native app a bare anchor would navigate the
WebView itself away with no way back, so a web page opens in an in-app browser
the athlete can dismiss and a mail or phone link goes to the app that owns it.
In a browser it is an ordinary anchor, opening a web page in a new tab.

## Input

Nine controls, and the answer is which data is being entered rather than which
one looks right:

| The data                          | Use                                |
| --------------------------------- | ---------------------------------- |
| Text, on one line or many         | `<AppInput>` / `<AppTextarea>`     |
| A weight or a count, typed        | `<AppNumberField>`                 |
| A count, nudged rather than typed | `<AppStepper>`                     |
| A rest typed as "1:30" or "130"   | `<AppDurationInput>`               |
| A rest nudged in half-minutes     | `<AppDurationStepper>`             |
| A date and a time                 | `<AppDatetimeField>`               |
| What the user is searching for    | `<AppSearchField>`                 |
| On or off                         | `<AppSwitch>`                      |
| Two or three named options        | `<AppSegmented density="compact">` |

The two pairs are the ones worth reading twice. `<AppDurationInput>` is typed
and `<AppDurationStepper>` is read off a clock and nudged; `<AppSwitch>` is a
boolean and a compact `<AppSegmented>` is two or three named things, which is
not the same question even when the screen only has two states.

### `<AppInput>`

The app's text field: one height from the control scale, one border, one focus
ring. `label` renders the field's own label; without it a caller must supply
`aria-label`. Pass `invalid` to mark it, `hint` for the line underneath, and
`labelAction` for a control that shares the label's line — the login screen's
"Forgot your password?".

`variant="hero"` is for the one field a screen is built around, like a routine's
name: the label rises to the caps overline register on the page background, and
the input keeps the standard treatment. A form of many fields keeps the default.

### `<AppTextarea>`

The multi-line field, matching `<AppInput>`'s border and focus treatment.
`autosize` grows it with its content instead of scrolling.

### `<AppPasswordInput>`

An `<AppInput>` that hides what is typed, with a toggle to show it. The toggle
fills the field's height rather than the glyph's, so it is a real tap target.

### `<AppSearchField>`

A magnifier and a `type="search"` input, in the single arrangement the app uses
for searching. `label` names the field once and becomes both the placeholder and
the accessible name. `size="lg"` is the home search panel, where the field is
the screen; `trailing` puts a control inside the field's border.

### `<AppNumberField>` and `<AppDurationInput>`

The two fields a set is logged with. Both keep the text being typed rather than
the number read back from it — rendering the value straight into the input eats
the keystroke halfway through "3.5", because "3." parses to 3 and is written
back as "3". `<AppNumberField>` takes an optional `unit`, drawn inside the
field's border as a label on it rather than a control in it.

Both are `type="text"` with an `inputMode`, not `type="number"`: a spinner on a
set row is a mis-tap waiting to happen, and a scroll wheel over one silently
changes what was logged.

### `<AppDatetimeField>`

A moment, shown as "Fri 28 Aug · 20:42" with an Edit affordance. The native
datetime-local input is stretched invisibly over the field, so a tap opens the
platform's own picker and assistive tech lands on a real control — but nobody
reads a raw "2026-08-28T20:42" again.

### `<AppStepper>`

A number nudged in steps, shown between a − and a + as a `spinbutton`. For a
value that is read and adjusted rather than typed exactly — how many rounds a
circuit is prescribed for. `format` decides how the value reads, on the screen
and to a screen reader; `decreaseLabel` and `increaseLabel` name the two buttons
after the field they adjust, so a card holding several steppers still reads
unambiguously.

### `<AppDurationStepper>`

`<AppStepper>` over a rest: the value reads as `m:ss` and the buttons say how
many seconds they move. For a rest read off a clock and adjusted in half-minutes
— every rest in the routine builder. `label` names the control and is what the
two buttons build their own names from.

The value is shown, not typed: a field in the middle of the control asked every
screen holding one to carry a border, a focus ring and a keyboard for an edit
nobody was making. It is a `spinbutton`, so the value is announced as it changes
and the arrow keys move it — what typing gave a keyboard, kept.

### `<AppSwitch>`

On or off, decided the moment it is tapped. `label` is required — a track and a
knob have no accessible name of their own.

## Surfaces

### `<AppCard>`

The panel: rounded, on `--color-surface`, lifted by the card shadow. **No
border** — elevation and a hairline never combine, so a top-level card takes
the shadow and a container nested inside one closes its edge instead. That is
what the `card` utility draws too, and a component that styles its own
container applies it in the CSS module rather than nesting an `<AppCard>`:
same shape, one definition.

### `<AppPageHeader>`

A screen's title block: an optional eyebrow, the `h1`, an optional lead
paragraph, and an optional action on the right. Every tab root opens with one,
which is what keeps titles at the same size and the same distance from the
content below.

### `<AppCarousel>`

Panels swiped one at a time, with dots saying where in the row you are. The row
bleeds past the page's gutters so the next panel peeks in from the edge — a row
that ends flush at its container reads as a card, and nobody swipes a card —
and snapping is what makes that peek a promise: a drag lands on a panel rather
than wherever the finger left off.

`label` names the row, and each slide carries its own `label` because the dots
are real buttons rather than the decoration they look like: the peek only
invites a thumb, and a pointer or a keyboard needs somewhere to click. A dot is
named for the panel it goes to _and_ its place in the row — two panels can
carry the same name, and two dots may not — and is the tap-target floor square
with the 6px indicator drawn inside it.

### `<AppSheet>` and `<SheetAction>`

One bottom sheet for every modal surface: drag handle, optional eyebrow, title,
body copy, a content region for list-style sheets, and stacked full-width
actions. `<SheetAction>`'s `tone` is the ranking rather than a colour, and it
is a prop rather than a class so a caller cannot invent a fifth one.

It slides in and out on its own (a fade-and-settle when centred on desktop),
even though callers close it by unmounting: the sheet stages its own exit, so
keep mounting it conditionally rather than reaching for an `open` prop.

### `<AppSegmented>` and `<AppSegmentedNav>`

Pick one of these. `<AppSegmented>` takes `options` and reports the value that
was chosen; `<AppSegmentedNav>` is the same control where each option is its own
route. `label` is required — a row of unlabelled options says nothing to a
screen reader — and each option carries `aria-pressed`, not just a class.
`density="compact"` is for short labels — numeric ranges (7D, 4W, 1Y) and a
switch that has to share a row with a title. Nothing long enough to need the
room it gives up.

A row too wide for its container scrolls, and the edge still hiding an option
fades out. Without the fade a cut-off label — "Distance × time | Re…" — reads
as a rendering fault rather than as something to swipe.

### `<DropdownButton>`

The ⋯ menu. Items either navigate (`href`) or act (`func`); an item marked
`destructive` is drawn in the danger colour, since not every action is a delete.

## Lists and states

### `<AppList>`

The card that holds rows. `canFetch` decides whether it also fetches its next
page as the bottom scrolls into view, so the same component is the plain
container and the infinite one — a list that has everything it will ever have
simply leaves the sentinel out.

`heading` is a section label above the first row, drawn as the app's eyebrow.
It is also the list's accessible name, so the row itself is `aria-hidden` and
the section is announced once rather than twice. One card, one heading: a list
that wants two of them is two cards.

### `<AppListRow>`

A tile, what the row is, what it says, and what it is worth. Four screens drew
this by hand — the exercise library, the workout history, and the same personal
best twice — at two type scales, two paddings, and two answers to whether a
link shows where it goes. `to` is that answer now: **a row that navigates
always shows the chevron**, so tappable is something the row looks rather than
something the reader finds out.

Below 520px the `trailing` value drops under the title instead of competing
with it: on a 390px screen a long exercise name and its heaviest set cannot
both have the room they need on one line.

`tone="danger"` is the row that destroys something. Danger is the title's
colour, never a red fill — the same rule `<AppButton colour="destructive">`
follows, because a red panel shouts before it is read.

### `<AppOptionRow>`

A whole row that is one tap: an optional `leading` tile, the copy, an optional
`trailing` icon. Pass `selected` only for a row that toggles — a row that picks
and closes has no pressed state, and `aria-pressed="false"` on one says the
wrong thing. `flat` drops the border for a row inside an already-divided list.

### `<AppPreferenceRow>`

A preference and the control that changes it, on one row: the copy on the
left, a switch or a compact segmented on the right. It draws the same row
shape `<AppListRow>` does, so one card holds both kinds of setting — the ones
that open a screen and the ones that are changed where they stand.

`error` is why the last change did not save. A setting applies the moment it is
tapped, so a refused one has nowhere to surface but the row it was made on: the
control reverts and the line appears under the copy, still beside it.

### `<AppValueChip>`

A value on a row, and the way to the control that changes it: the rest a routine
gives an exercise reads as a pill on the row and unfolds its stepper only when
tapped. `label` is required — a duration on its own names nothing — and
`expanded` says whether what it opens is showing.

### `<AppChip>`

A small pill of fact beside a title. `tone="record"` is the PR chip — the only
gold in the product, worn wherever a personal record was set. The default
neutral tone is a count ("5 exercises"). It states, never toggles: anything
tappable is a button or a segment.

### `<AppStat>`

One measured figure: an overline naming it, the number, and the unit set
quieter beside it. `unit` is its own prop rather than part of the value because
a caller that concatenates the two cannot set them differently — which is what
every screen that wrote this out by hand ended up doing. `size` picks the
figure's step (`lg` for a card's headline number, `md` for one tile in a grid
of them, `xl` for a figure the screen is built around) and `tone="record"`
paints it gold, which as everywhere else means a
personal record. The container is the caller's: a hairline-divided grid cell
and a sunken tile are the same stat in two frames.

### `<AppUnreadDot>`

The ink dot at the right edge of a row not yet seen, before the chevron. It is
`aria-hidden` — the row says "unread" in words to a screen reader, because a
dot says nothing. It goes in an `<AppListRow>`'s `trailing`, which is what puts
it before the chevron rather than after.

### `<AppEmptyState>`

Nothing to show, and what to do about it. `action` is required — not required
to exist, required to be decided. A screen with genuinely nowhere to go writes
`action="none"` in its own markup, where a reviewer sees the choice being made.

### `<AppEmptyInline>`

One muted line saying a section of a screen is empty, for a card that has
plenty else around it. The difference from `<AppEmptyState>` is scope, and it
decides which one a screen wants: that one is the whole screen and always
offers a way forward, this one is a list inside a screen that is already
working. Five screens said this five ways, from a bare "Nothing here yet…" row
to a centred two-line block with its own heading — a heading that outranked the
card's own.

### `<AppErrorState>`

The counterpart to `<AppEmptyState>`, and the reason both exist: a screen that
only checks `length === 0` renders an unreachable server as an empty list,
which is the more confident of the two claims and the harder one to argue
with. `onRetry` is required for the same reason `action` is over there — a
dead end is not a state. `compact` is the one-row form, for a failure under
content that did arrive.

### `<AppInlineError>`

An action's failure, said beside the control that raised it. Errors never
toast: a toast floats away from what needs correcting and dismisses itself,
so the message stays in the form, sheet or card until it is fixed. Rendered
with `role="alert"`, and takes an `id` so a field can point at it with
`aria-describedby`. The difference from `<AppErrorState>` is what failed: that
one is a fetch the screen cannot render without, this one is an action whose
screen is otherwise fine.

### `<AppSkeleton>`

The pulsating placeholder for anything that fetches from the API. Its
`.loading-card` class doubles as the screenshot harness's settle sentinel, so a
screen that fetches must show one rather than a spinner or a sentence.
