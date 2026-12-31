// Consistency checks that would otherwise be caught by a store reviewer or a user:
//
//   node scripts/check-release.mjs          -> run in CI on every PR
//   node scripts/check-release.mjs v1.2.0   -> run by the release workflow with the pushed tag
//
// Exits with 1 and lists every problem found.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(ROOT, path), 'utf8');
const manifest = JSON.parse(read('extension/manifest.json'));
const pkg = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json'));
const changelog = read('CHANGELOG.md');
const tag = process.argv[2];

// Changing these is a decision: the privacy policy, the store privacy tabs and docs/release.md must follow
const ALLOWED_PERMISSIONS = ['alarms', 'idle', 'notifications', 'storage'];
const ALLOWED_HOSTS = ['https://api.ksef.mf.gov.pl/*'];

const problems = [];
const check = (ok, message) => ok || problems.push(message);
const version = manifest.version;

// Versions
check(
	/^\d+\.\d+\.\d+$/.test(version),
	`manifest version "${version}" must be X.Y.Z (stores accept digits and dots only)`,
);
check(pkg.version === version, `package.json version ${pkg.version} differs from manifest ${version}`);
check(
	lock.version === version,
	`package-lock.json version ${lock.version} differs from manifest ${version} (run npm install)`,
);
const released = changelog.match(
	new RegExp(`^## \\[${version.replaceAll('.', '\\.')}\\] - (\\d{4}-\\d{2}-\\d{2})$`, 'm'),
);
check(released, `CHANGELOG.md has no "## [${version}] - YYYY-MM-DD" section for the manifest version`);
if (tag) {
	check(tag === `v${version}`, `tag ${tag} does not match manifest version ${version}`);
	check(
		!/^## \[Niewydane\]\s*\n+### /m.test(changelog),
		'CHANGELOG.md still has entries under [Niewydane]; move them to the release section',
	);
}

// Store limits (Chrome Web Store)
check(manifest.name.length <= 75, `name is ${manifest.name.length} characters, the limit is 75`);
check(manifest.description.length <= 132, `description is ${manifest.description.length} characters, the limit is 132`);

// Files the manifest points to
const referenced = [
	manifest.background?.service_worker,
	manifest.action?.default_popup,
	...Object.values(manifest.icons ?? {}),
	...Object.values(manifest.action?.default_icon ?? {}),
].filter(Boolean);
for (const file of referenced)
	check(existsSync(join(ROOT, 'extension', file)), `manifest points to extension/${file}, which does not exist`);

// Permissions
for (const permission of manifest.permissions ?? []) {
	check(
		ALLOWED_PERMISSIONS.includes(permission),
		`permission "${permission}" is new: update the privacy policy, the store privacy tabs and ALLOWED_PERMISSIONS`,
	);
}
for (const host of manifest.host_permissions ?? []) {
	check(
		ALLOWED_HOSTS.includes(host),
		`host permission "${host}" is new: update the privacy policy, the store privacy tabs and ALLOWED_HOSTS`,
	);
}

// Claims in user-facing texts
for (const file of ['README.md', 'store/listing.md']) {
	const minimum = manifest.minimum_chrome_version;
	const claims = [...read(file).matchAll(/Chrome[^\n\d]{0,40}?(\d{2,3})(?:\+|%2B)/g)].map((m) => m[1]);
	check(
		claims.length && claims.every((v) => v === minimum),
		`${file} states Chrome ${claims.join(', ') || '(nothing)'}, the manifest requires ${minimum}`,
	);
}
// Every server the code talks to must be named in the privacy policy
const policy = read('docs/privacy-policy.html');
for (const host of [
	'api.ksef.mf.gov.pl',
	new URL(read('extension/company-lookup.js').match(/WHITE_LIST_URL = '([^']+)'/)[1]).host,
]) {
	check(policy.includes(host), `docs/privacy-policy.html does not mention ${host}`);
}
for (const permission of manifest.permissions ?? []) {
	check(
		policy.includes(`<strong>${permission}</strong>`),
		`docs/privacy-policy.html does not explain the "${permission}" permission`,
	);
}

// Firefox (AMO)
const gecko = manifest.browser_specific_settings?.gecko;
check(gecko?.id, 'browser_specific_settings.gecko.id is missing (AMO needs a stable id)');
check(gecko?.strict_min_version, 'browser_specific_settings.gecko.strict_min_version is missing');
check(
	gecko?.data_collection_permissions?.required?.length,
	'gecko.data_collection_permissions.required is missing (AMO rejects the package)',
);

if (problems.length) {
	console.error(`check-release: ${problems.length} problem(s)\n${problems.map((p) => `  - ${p}`).join('\n')}`);
	process.exit(1);
}
console.log(`check-release: OK (version ${version}${tag ? `, tag ${tag}` : ''})`);
