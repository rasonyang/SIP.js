# How to release this fork

A release is a tag `v<major.minor.patch>` and a GitHub release with the package `sip.js-<major.minor.patch>.tgz` attached. Nothing is published to npm.

## Prepare

In a pull request to `main`:

1. Describe the changes in a new section of `CHANGELOG.md`.
2. Update the version in the install command of `README.md`.
3. Set the version, on macOS, as the script uses its `sed`:
   ```sh
   npm version <major.minor.patch> --git-tag-version false
   ```
   This changes `package.json`, `package-lock.json` and `src/version.ts`. Do not edit the numbers by hand. Commit the three files as `Version <major.minor.patch>`.

The check `test` builds and tests the pull request and keeps the package as an artifact of the run. To try it in a project: `gh run download <run id> -R rasonyang/SIP.js -n package`, then `npm install <path to the .tgz>` there.

## Publish

1. Merge the pull request and wait until `test` is green on `main`.
2. Publish the release, with the new section of `CHANGELOG.md` as its notes. This creates the tag:
   ```sh
   gh release create v<major.minor.patch> -R rasonyang/SIP.js --target <full sha of the merge commit> --title "SIP.js <major.minor.patch>" --notes-file <file>
   ```
3. The workflow `Release` checks that the tag, `package.json` and `src/version.ts` name the same version, runs the tests, and attaches the package.
4. Compare the attached package with one built from the tag. The two hashes have to be the same:
   ```sh
   gh release view v<major.minor.patch> -R rasonyang/SIP.js --json assets --jq '.assets[] | .name + " " + .digest'
   git checkout v<major.minor.patch> && npm ci && npm pack && shasum -a 256 sip.js-<major.minor.patch>.tgz
   ```

## If something goes wrong

- If the workflow failed before the upload, run it again for the tag: `gh workflow run release.yml -R rasonyang/SIP.js -f tag=v<major.minor.patch>`.
- An attached package never changes, because the lock files of the projects which use it have its hash. The workflow fails if the release already has the file. Fix a mistake with the next version.
