import fs from 'node:fs/promises';
import {createHash, randomUUID} from 'node:crypto';
import os from 'node:os';
import {promisify} from 'node:util';
import childProcess from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const execFile = promisify(childProcess.execFile);

// Binary source → https://github.com/sindresorhus/macos-wallpaper
const binary = path.join(__dirname, 'macos-wallpaper');

export async function getWallpaper({screen = 'main'} = {}) {
	let {stdout} = await execFile(binary, ['get', '--screen', screen]);
	stdout = stdout.trim();

	if (screen === 'all') {
		return stdout.split('\n');
	}

	return stdout;
}

async function getFileSignature(filePath) {
	try {
		const stat = await fs.stat(filePath);
		if (!stat.isFile()) {
			return undefined;
		}

		const content = await fs.readFile(filePath);
		const hash = createHash('sha256').update(content).digest('hex');

		return {size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino, hash};
	} catch {
		return undefined;
	}
}

function isSameSignature(first, second) {
	return Boolean(
		first
		&& second
		&& first.size === second.size
		&& first.mtimeMs === second.mtimeMs
		&& first.ino === second.ino
		&& first.hash === second.hash,
	);
}

async function getCurrentWallpaperPaths(exec, screen) {
	const {stdout} = await exec(binary, ['get', '--screen', screen]);
	const output = stdout.replace(/\r?\n$/, '');

	if (screen === 'all') {
		return output.split('\n');
	}

	return [output];
}

async function setDirectly(exec, resolvedPath, screen, scale) {
	await exec(binary, ['set', resolvedPath, '--screen', screen, '--scale', scale]);
}

async function removeFile(filePath) {
	try {
		await fs.rm(filePath, {force: true});
	} catch {
		// Best-effort cleanup; never mask the wallpaper error.
	}
}

async function refreshWithoutFlash(exec, resolvedPath, screen, scale) {
	const temporaryPath = path.join(os.tmpdir(), `wallpaper-${randomUUID()}${path.extname(resolvedPath)}`);

	try {
		await fs.copyFile(resolvedPath, temporaryPath);
	} catch {
		await removeFile(temporaryPath);
		await setDirectly(exec, resolvedPath, screen, scale);
		return;
	}

	let didSetOriginalPath = false;

	try {
		await setDirectly(exec, temporaryPath, screen, scale);
		await setDirectly(exec, resolvedPath, screen, scale);
		didSetOriginalPath = true;
	} finally {
		// Keep the temporary image on failure: the wallpaper may still reference it.
		if (didSetOriginalPath) {
			await removeFile(temporaryPath);
		}
	}
}

export function createSetWallpaper(exec, state = {}) {
	const setWallpaperInternal = async (imagePath, {screen = 'all', scale = 'auto'} = {}) => {
		if (typeof imagePath !== 'string') {
			throw new TypeError('Expected a string');
		}

		const resolvedPath = path.resolve(imagePath);
		const signature = await getFileSignature(resolvedPath);

		if (signature) {
			let currentPaths;
			try {
				currentPaths = await getCurrentWallpaperPaths(exec, screen);
			} catch {
				currentPaths = undefined;
			}

			if (currentPaths) {
				const matches = currentPaths.map(currentPath => path.resolve(currentPath) === resolvedPath);

				if (matches.some(Boolean)) {
					const {lastSet} = state;
					const isUnchanged = lastSet
						&& lastSet.screen === screen
						&& lastSet.scale === scale
						&& lastSet.resolvedPath === resolvedPath
						&& isSameSignature(lastSet.signature, signature);

					if (isUnchanged && matches.every(Boolean)) {
						return;
					}

					await refreshWithoutFlash(exec, resolvedPath, screen, scale);
					state.lastSet = {screen, scale, resolvedPath, signature};
					return;
				}
			}
		}

		await setDirectly(exec, resolvedPath, screen, scale);
		state.lastSet = {screen, scale, resolvedPath, signature};
	};

	let tail = Promise.resolve();

	return (imagePath, options) => {
		const run = tail.then(() => setWallpaperInternal(imagePath, options));
		tail = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	};
}

export const setWallpaper = createSetWallpaper(execFile);

export async function setSolidColorWallpaper(color, {screen = 'all'} = {}) {
	if (typeof color !== 'string') {
		throw new TypeError('Expected a string');
	}

	const arguments_ = [
		'set-solid-color',
		color,
		'--screen',
		screen,
	];

	await execFile(binary, arguments_);
}

export async function screens() {
	const {stdout} = await execFile(binary, ['screens']);
	return stdout.trim().split('\n').map(line => line.replace(/^\d+ - /, ''));
}
