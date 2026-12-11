import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import test from 'ava';
import {createSetWallpaper} from './macos.js';

const fixturePath = path.resolve('fixture.jpg');
const secondFixturePath = path.resolve('fixture2.jpg');

function createFakeBinary(initialWallpapers = ['']) {
	const calls = [];
	let wallpapers = [...initialWallpapers];

	const getScreenIndexes = screen => {
		if (screen === 'all') {
			return wallpapers.map((wallpaper, index) => index);
		}

		if (screen === 'main') {
			return [0];
		}

		return [Number(screen)];
	};

	const updateWallpapers = (screen, target) => {
		for (const index of getScreenIndexes(screen)) {
			wallpapers[index] = target;
		}
	};

	const exec = async (binaryPath, arguments_) => {
		calls.push(arguments_);
		const [command] = arguments_;

		if (command === 'get') {
			const screen = arguments_[2];

			if (screen === 'all') {
				return {stdout: `${wallpapers.join('\n')}\n`};
			}

			if (screen === 'main') {
				return {stdout: `${wallpapers[0]}\n`};
			}

			const index = Number(screen);
			if (!Number.isInteger(index) || index < 0 || index >= wallpapers.length) {
				throw new Error(`Unknown screen: ${screen}`);
			}

			return {stdout: `${wallpapers[index]}\n`};
		}

		if (command === 'set') {
			const target = arguments_[1];
			if (target === '') {
				throw new Error('The binary must never be asked to set an empty path');
			}

			try {
				await fs.access(target);
			} catch {
				throw new Error(`The file doesn't exist: ${target}`);
			}

			const screen = arguments_[3];
			const screenIndexes = getScreenIndexes(screen);

			if (screenIndexes.some(index => wallpapers[index] === target)) {
				throw new Error('The binary would clear the wallpaper before setting the same path');
			}

			updateWallpapers(screen, target);
			return {stdout: ''};
		}

		throw new Error(`Unexpected command: ${command}`);
	};

	return {
		exec,
		calls,
		getWallpapers: () => [...wallpapers],
		setWallpapers(nextWallpapers) {
			wallpapers = [...nextWallpapers];
		},
	};
}

function getSetCalls(calls) {
	return calls.filter(arguments_ => arguments_[0] === 'set');
}

test('skips setting the same unchanged wallpaper again', async t => {
	const fake = createFakeBinary([fixturePath]);
	const setWallpaper = createSetWallpaper(fake.exec);

	await setWallpaper(fixturePath);
	fake.calls.length = 0;

	await setWallpaper(fixturePath);

	t.deepEqual(fake.calls.map(arguments_ => arguments_[0]), ['get']);
});

test('avoids the flash path when the current wallpaper is already the target', async t => {
	const fake = createFakeBinary([fixturePath]);
	const setWallpaper = createSetWallpaper(fake.exec);

	await setWallpaper(fixturePath);

	const setTargets = getSetCalls(fake.calls).map(arguments_ => arguments_[1]);
	t.is(setTargets.length, 2);
	t.not(setTargets[0], fixturePath);
	t.is(setTargets[1], fixturePath);
});

test('updates the wallpaper when a different image is set', async t => {
	const fake = createFakeBinary(['']);
	const setWallpaper = createSetWallpaper(fake.exec);

	await setWallpaper(secondFixturePath);
	await setWallpaper(fixturePath);

	const setCalls = getSetCalls(fake.calls);
	t.is(setCalls.length, 2);
	t.is(setCalls[0][1], secondFixturePath);
	t.is(setCalls[1][1], fixturePath);
});

test('treats relative and absolute paths to the same file as equivalent', async t => {
	const fake = createFakeBinary(['']);
	const setWallpaper = createSetWallpaper(fake.exec);

	await setWallpaper('fixture.jpg');
	fake.calls.length = 0;

	await setWallpaper(fixturePath);

	t.deepEqual(fake.calls.map(arguments_ => arguments_[0]), ['get']);
});

test('does not conflate different files with similar names', async t => {
	const fake = createFakeBinary([fixturePath]);
	const setWallpaper = createSetWallpaper(fake.exec);

	await setWallpaper(secondFixturePath);

	const setCalls = getSetCalls(fake.calls);
	t.is(setCalls.length, 1);
	t.is(setCalls[0][1], secondFixturePath);
});

test('refreshes without the empty-url fallback when the file content changes', async t => {
	const imagePath = path.join(os.tmpdir(), `wallpaper-test-${randomUUID()}.jpg`);
	await fs.copyFile(fixturePath, imagePath);

	try {
		const fake = createFakeBinary([imagePath]);
		const setWallpaper = createSetWallpaper(fake.exec);

		await setWallpaper(imagePath);
		fake.calls.length = 0;

		await fs.appendFile(imagePath, 'changed');
		await setWallpaper(imagePath);

		const setCalls = getSetCalls(fake.calls);
		t.is(setCalls.length, 2);
		t.not(setCalls[0][1], imagePath);
		t.is(setCalls[1][1], imagePath);
		await t.throwsAsync(fs.access(setCalls[0][1]));
	} finally {
		await fs.rm(imagePath, {force: true});
	}
});

test('refreshes when a same-sized file is replaced with restored timestamps', async t => {
	const imagePath = path.join(os.tmpdir(), `wallpaper-test-${randomUUID()}.jpg`);
	await fs.copyFile(fixturePath, imagePath);

	try {
		const fake = createFakeBinary([imagePath]);
		const setWallpaper = createSetWallpaper(fake.exec);

		await setWallpaper(imagePath);
		fake.calls.length = 0;

		const stat = await fs.stat(imagePath);
		const content = await fs.readFile(imagePath);
		content[0] = content[0] === 0 ? 1 : 0;
		await fs.writeFile(imagePath, content);
		await fs.utimes(imagePath, stat.atimeMs / 1000, stat.mtimeMs / 1000);

		await setWallpaper(imagePath);

		const setCalls = getSetCalls(fake.calls);
		t.is(setCalls.length, 2);
		t.not(setCalls[0][1], imagePath);
		t.is(setCalls[1][1], imagePath);
	} finally {
		await fs.rm(imagePath, {force: true});
	}
});

test('refreshes when the same image is set with a different scale', async t => {
	const fake = createFakeBinary([fixturePath]);
	const setWallpaper = createSetWallpaper(fake.exec);

	await setWallpaper(fixturePath, {scale: 'auto'});
	fake.calls.length = 0;

	await setWallpaper(fixturePath, {scale: 'fill'});

	const setCalls = getSetCalls(fake.calls);
	t.is(setCalls.length, 2);
	for (const call of setCalls) {
		t.is(call[5], 'fill');
	}
});

test('handles multiple screens with the "all" screen option', async t => {
	const fake = createFakeBinary([fixturePath, secondFixturePath]);
	const setWallpaper = createSetWallpaper(fake.exec);

	await setWallpaper(fixturePath);

	const setCalls = getSetCalls(fake.calls);
	t.is(setCalls.length, 2);
	t.true(setCalls.every(call => call[3] === 'all'));

	fake.calls.length = 0;
	await setWallpaper(fixturePath);

	t.deepEqual(fake.calls.map(arguments_ => arguments_[0]), ['get']);
});

test('avoids the same-path clear branch when only some screens already show the target', async t => {
	const fake = createFakeBinary([fixturePath, secondFixturePath]);
	const setWallpaper = createSetWallpaper(fake.exec);

	await t.notThrowsAsync(setWallpaper(fixturePath));

	const setCalls = getSetCalls(fake.calls);
	t.is(setCalls.length, 2);
	t.true(setCalls.every(call => call[3] === 'all'));
	t.not(setCalls[0][1], fixturePath);
	t.not(setCalls[0][1], secondFixturePath);
	t.is(setCalls[1][1], fixturePath);
	t.deepEqual(fake.getWallpapers(), [fixturePath, fixturePath]);

	fake.calls.length = 0;
	await setWallpaper(fixturePath);
	t.deepEqual(fake.calls.map(arguments_ => arguments_[0]), ['get']);

	const reversed = createFakeBinary([secondFixturePath, fixturePath]);
	const setWallpaperReversed = createSetWallpaper(reversed.exec);
	await t.notThrowsAsync(setWallpaperReversed(fixturePath));
	t.deepEqual(reversed.getWallpapers(), [fixturePath, fixturePath]);
});

test('does not skip when a screen has no wallpaper while another shows the target', async t => {
	const fake = createFakeBinary([fixturePath, fixturePath]);
	const setWallpaper = createSetWallpaper(fake.exec);

	await setWallpaper(fixturePath);

	const expectRefresh = async wallpapers => {
		fake.setWallpapers(wallpapers);
		fake.calls.length = 0;
		await setWallpaper(fixturePath);

		const setCalls = getSetCalls(fake.calls);
		t.is(setCalls.length, 2);
		t.deepEqual(fake.getWallpapers(), [fixturePath, fixturePath]);
	};

	await expectRefresh(['', fixturePath]);
	await expectRefresh([fixturePath, '']);
});

test('rejects when the image does not exist and does not cache the failure', async t => {
	const fake = createFakeBinary(['']);
	const setWallpaper = createSetWallpaper(fake.exec);
	const missingPath = path.resolve('does-not-exist.jpg');

	await t.throwsAsync(setWallpaper(missingPath), {message: /doesn't exist/});
	fake.calls.length = 0;
	await t.throwsAsync(setWallpaper(missingPath), {message: /doesn't exist/});

	t.is(fake.calls.length, 1);
	t.is(fake.calls[0][0], 'set');
});

test('keeps the temporary image when the final set fails', async t => {
	const fake = createFakeBinary([fixturePath]);
	let failOriginalPathOnce = true;
	const exec = async (binaryPath, arguments_) => {
		if (
			arguments_[0] === 'set'
			&& arguments_[1] === fixturePath
			&& failOriginalPathOnce
		) {
			failOriginalPathOnce = false;
			throw new Error('set failed');
		}

		return fake.exec(binaryPath, arguments_);
	};

	const setWallpaper = createSetWallpaper(exec);

	const error = await t.throwsAsync(setWallpaper(fixturePath));
	t.is(error.message, 'set failed');

	const temporaryPath = getSetCalls(fake.calls)[0][1];
	t.not(temporaryPath, fixturePath);

	try {
		await fs.access(temporaryPath);
		t.is(fake.getWallpapers()[0], temporaryPath);

		await setWallpaper(fixturePath);
		t.is(fake.getWallpapers()[0], fixturePath);
	} finally {
		await fs.rm(temporaryPath, {force: true});
	}
});

test('rejects non-string paths with a TypeError without invoking the binary', async t => {
	const fake = createFakeBinary(['']);
	const setWallpaper = createSetWallpaper(fake.exec);

	await t.throwsAsync(setWallpaper(42), {instanceOf: TypeError, message: 'Expected a string'});
	t.is(fake.calls.length, 0);
});

test('falls back to setting directly when reading the current wallpaper fails', async t => {
	const fake = createFakeBinary(['']);
	const exec = async (binaryPath, arguments_) => {
		if (arguments_[0] === 'get') {
			throw new Error('get failed');
		}

		return fake.exec(binaryPath, arguments_);
	};

	const setWallpaper = createSetWallpaper(exec);

	await t.notThrowsAsync(setWallpaper(fixturePath));

	const setCalls = getSetCalls(fake.calls);
	t.is(setCalls.length, 1);
	t.is(setCalls[0][1], fixturePath);
});

test('serializes concurrent calls so a repeat is still skipped', async t => {
	const fake = createFakeBinary([fixturePath]);
	const setWallpaper = createSetWallpaper(fake.exec);

	await Promise.all([
		setWallpaper(fixturePath),
		setWallpaper(fixturePath),
	]);

	const setCalls = getSetCalls(fake.calls);
	t.is(setCalls.length, 2);
});
