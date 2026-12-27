# Add the JSA calendar to Google Calendar (issue #19)

## Intent

A member taps one button on the Calendar page and gets the JSA events in their own calendar. Events added, changed or removed on `/admin` follow by themselves.

## Goals and non-goals

- One button, with current events showing right away.
- `/admin` stays the only place to edit events.
- The site never asks members for access to their calendar.
- Not included: copying edits made in Google Calendar back to the website, or a button on each event.

## Approaches considered

| Approach                                                      | Trade-off                                                            | Decision   |
| ------------------------------------------------------------- | -------------------------------------------------------------------- | ---------- |
| `.ics` feed built with the site, or served live by a function | Little setup, but Google can take hours to pick up a change          | No         |
| Button that signs in with Google and copies every event       | Instant, but needs member permission and doesn't pick up new events  | No         |
| **A JSA Google Calendar kept in step by the site**            | Instant and self-updating, but needs a service account and sync code | **Chosen** |

## How it works

1. **One-time setup:** create a public calendar under the club's Google account, and a Google service account that can edit that calendar only. The service account key is a Supabase secret.
2. **Sync:** a new Supabase function, `sync-calendar`, checks that the caller is an admin (as `publish-site` does), reads `calendar_events` and makes the Google calendar match.
3. **Trigger:** `/admin` calls the function after every calendar save, delete, hide or unhide, and says so if it fails.
4. **Button:** the Calendar page links to Google Calendar's "add this calendar" page. A second link gives Apple and other calendars the public iCal address.

## Sync rules

- Each sync compares the whole list, so a later save repairs an earlier failure.
- Each Google event's ID comes from the row's ID, so syncing twice makes no duplicates.
- Only events the sync created are changed or removed.
- Times are in `America/Los_Angeles`.

| Website event      | In Google Calendar                                    |
| ------------------ | ----------------------------------------------------- |
| Start and end time | The same                                              |
| Start time only    | One hour long                                         |
| No start time      | Read from the old text time, otherwise all day        |
| Repeats weekly     | Weekly repeat, ending on the end date if there is one |
| Break              | All-day event across its dates                        |
| Hidden or deleted  | Removed                                               |
| Date TBD           | Left off until it has a date                          |

## Left to the builder

- Checking the add-calendar link on iPhone and Android, where it may behave differently from a desktop browser.
- Bringing back an event that was hidden: Google keeps removed IDs, so it has to be restored by update, not added again.
- The first sync that fills the empty calendar.
