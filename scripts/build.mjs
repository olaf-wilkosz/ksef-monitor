// Builds the store packages from extension/:
//
//   node scripts/build.mjs                  -> dist/chrome, dist/firefox and both zips
//   node scripts/build.mjs chrome           -> only the Chrome / Brave / Edge package
//   node scripts/build.mjs firefox          -> only the Firefox package
//   node scripts/build.mjs firefox --watch  -> dist/firefox rebuilt on every change in extension/ (no zip)
//
// extension/ itself loads unpacked in Chrome and Brave. Firefox (and Zen) load dist/firefox:
// there the background is bundled into one classic script, because Firefox does not run
// a module service worker, and the manifest declares it as an event page.
import { build as esbuild } from 'esbuild';
import { zipSync } from 'fflate';
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	watch,
	writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC = join(ROOT, 'extension');
const DIST = join(ROOT, 'dist');
const SLUG = 'ksef-monitor';
const TARGETS = ['chrome', 'firefox'];

const readManifest = () => JSON.parse(readFileSync(join(SRC, 'manifest.json'), 'utf8'));

/** Per-browser manifest: Chrome drops the Gecko block, Firefox gets an event page and no Chrome version. */
function manifestFor(target, manifest) {
	if (target === 'chrome') {
		const { browser_specific_settings: _geckoOnly, ...rest } = manifest;
		return rest;
	}
	const { minimum_chrome_version: _chromeOnly, ...rest } = manifest;
	return { ...rest, background: { scripts: [manifest.background.service_worker] } };
}

function listFiles(dir) {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? listFiles(path) : [path];
	});
}

/**
 * Brings dist/<target> in line with extension/ in place. The folder itself is never deleted:
 * a browser may have it loaded as a temporary add-on, and Windows would refuse.
 */
async function syncFolder(target) {
	const manifest = readManifest();
	const out = join(DIST, target);
	mkdirSync(out, { recursive: true });
	cpSync(SRC, out, { recursive: true, force: true });
	for (const file of listFiles(out)) {
		if (!existsSync(join(SRC, relative(out, file)))) rmSync(file, { force: true });
	}
	writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(manifestFor(target, manifest), null, '\t')}\n`);
	if (target === 'firefox') {
		const background = manifest.background.service_worker;
		await esbuild({
			entryPoints: [join(SRC, background)],
			outfile: join(out, background),
			bundle: true,
			format: 'iife',
			platform: 'browser',
			target: 'firefox128',
			logLevel: 'warning',
		});
	}
	return { out, version: manifest.version };
}

async function build(target) {
	const { out, version } = await syncFolder(target);
	// Manifest at the archive root, files in a stable order with a fixed date, so equal sources give equal zips
	const files = Object.fromEntries(
		listFiles(out)
			.sort()
			.map((path) => [relative(out, path).replaceAll('\\', '/'), readFileSync(path)]),
	);
	const zipPath = join(DIST, `${SLUG}-${version}-${target}.zip`);
	try {
		writeFileSync(zipPath, zipSync(files, { level: 9, mtime: new Date('2026-01-01T00:00:00Z') }));
	} catch (error) {
		throw new Error(
			`Could not write ${relative(ROOT, zipPath)} (${error.code}). Is a browser using that file? The folder dist/${target} is up to date.`,
			{
				cause: error,
			},
		);
	}
	const kb = (statSync(zipPath).size / 1024).toFixed(1);
	console.log(`${target}: ${relative(ROOT, zipPath)} (${Object.keys(files).length} files, ${kb} KB)`);
}

const args = process.argv.slice(2);
const wanted = args.find((arg) => !arg.startsWith('--'));
if (wanted && !TARGETS.includes(wanted)) throw new Error(`Unknown target "${wanted}" (chrome | firefox)`);

if (args.includes('--watch')) {
	const target = wanted ?? 'firefox';
	await syncFolder(target);
	console.log(
		`dist/${target} follows extension/. Load dist/${target}/manifest.json once, then reload the add-on after a change. Ctrl+C stops.`,
	);
	let timer = null;
	watch(SRC, { recursive: true }, () => {
		clearTimeout(timer);
		timer = setTimeout(async () => {
			try {
				await syncFolder(target);
				console.log(`${new Date().toLocaleTimeString()}  dist/${target} updated`);
			} catch (error) {
				console.error(error.message);
			}
		}, 250);
	});
} else {
	for (const target of wanted ? [wanted] : TARGETS) await build(target);
}
