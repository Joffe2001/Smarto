# Smarto study package format (`smarto-package/1`)

A study package describes a program's structure as data: years → semesters → courses → topics. It is one JSON file, `smarto-package.json`. Smarto validates it against [`packages/schema/smarto-package.schema.json`](../packages/schema/smarto-package.schema.json) before anything changes. Unknown fields are rejected. A package can never contain code, scripts, files or learner data.

## Minimal example

```json
{
  "format": "smarto-package/1",
  "id": "my-college-cs-2027",
  "version": "1.0.0",
  "name": "Computer Science, B.Sc. (example)",
  "language": "he",
  "compatibility": { "smarto_min": "2.0.0" },
  "provenance": {
    "compiled_at": "2027-01-10",
    "compiled_by": "a student",
    "sources": [{ "id": "src-plan", "title": "Official study plan 2027", "kind": "curriculum", "bundled": false }]
  },
  "structure": {
    "years": [{
      "ref": "y1", "name": "שנה א׳",
      "semesters": [{
        "ref": "y1s1", "name": "סמסטר א׳", "default_status": "active",
        "courses": [{
          "ref": "y1s1-intro", "name": "מבוא למדעי המחשב", "credits": 5, "source": "src-plan",
          "topics": [{ "ref": "intro-01", "name": "משתנים וטיפוסים", "origin": "official", "source": "src-plan", "planned_week": "שבוע 1" }]
        }]
      }]
    }]
  }
}
```

## Rules that keep packages honest

- **Provenance:** every course or topic may name a `source`, and `provenance.sources[].bundled` must be `false`. Packages never ship the original documents. Describe a document; do not include it.
- **Origin of topics:** `official` means the topic is stated in a document. `inferred` means you derived it. `enrichment` means it goes beyond the course. The tutor shows the difference.
- **Do not invent.** Leave out weekly topics, exam dates, lecturers and assignment requirements unless a document states them.
- **Record problems, do not fix them.** Put mismatches in `review_notes` (`severity: info | warning`), for example a stated credit total that differs from the sum. They appear in the install preview.
- **Uncertain enrollment:** `"enrollment": "placement_dependent"` with `"counts_credits": false` (as for English placement courses). For electives or specializations, use `choice_groups` and `"choice": "group:option"`. Those courses install only after the learner picks that option.
- **Future semesters:** `"default_status": "planned"`. They show collapsed and inactive.
- **No personal data:** no lecturer names or emails, no student details, no private project descriptions.

## How install and update behave

1. **Preview first.** Smarto shows what will be created, adopted, updated, and what conflicts with the learner's edits.
2. **Adopt, do not duplicate.** An existing year, semester or course with the same normalized name (or one of `aliases`) under the matching parent is linked. It is not created again. The learner's name stays.
3. **Three-way merge on update.** For each package-controlled field, Smarto keeps the value it last installed (`pkg_base`):
   - If the learner did not change the field, it takes the new package value.
   - If the learner changed it, the learner's value is kept and reported as a conflict.
4. **Nothing is deleted.** Items removed from a newer package version stay, listed as "kept". Uninstalling only unlinks.
5. **Installing twice is a no-op.**
6. Learner records (files, notes, assignments, attempts, sessions) are never part of a package and are never touched.

## Create, validate, share

- **Settings → Study packages → Create from my courses** exports your structure as a package (structure only).
- `npm test` validates the bundled packages. To check your own file, use **Settings → Study packages → Package from file**. The preview runs the full validation and shows errors.
- To contribute a package to this repository: add `packages/<id>/smarto-package.json`, add a `README.md` next to it that names the sources, and open a pull request.
