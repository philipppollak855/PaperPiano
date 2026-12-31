import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { computeVoiceDynamics, DYNAMICS_PROFILES } from '../audio/WebSoundFontEngine';
import { RemoteCalibrationModal, type RemoteCalibrationModalProps } from '../components/RemoteCalibrationModal';
import {
  KEYBOARD_61,
  WHITE_KEYS_61,
  BLACK_KEYS_61,
  KEYBOARD_88,
  WHITE_KEYS_88,
  BLACK_KEYS_88,
  getKeyboardSpec,
  hitTestKeyboard,
  MIDI_MIN,
  MIDI_MAX,
  hitTestKeyboard61,
  midiToNoteName,
  formatActiveNotes,
} from './keyboardGeometry';
import {
  computeUnitToQuadHomography,
  invertHomography,
  applyHomography,
  projectFingertipToKeyboard,
  isValidConvexQuad,
  isPreviewKeyboardUpsideDown,
  mapPreviewPoint,
  mirrorPreviewPoint,
  DEFAULT_NORMALIZED_QUAD,
  type QuadCorners,
} from './homography';
import { HybridTapDetector } from './tapDetector';
import { parseSoundFont2 } from './sf2Parser';
import { buildZipArchive, crc32 } from './zipBuilder';
import { buildAllTileSvgFiles, computePrintLayout, getKeyboardLengthPresets } from './printLayout';
import {
  buildConcertDemoScore,
  computeFallingNoteRectY,
  parsePartnerMessage,
  serializePartnerMessage,
  VISUALIZER_THEMES,
  VISUALIZER_EFFECTS,
  VISUALIZER_NOTE_STYLES,
  advanceStageParticle,
  createStageBurst,
  filterVisualizerThemes,
  getNoteColors,
} from './partnerVisualizer';
import {
  buildMqttConnectPacket,
  buildMqttPublishPacket,
  buildMqttSubscribePacket,
  decodeMqttPackets,
  generatePairingCode,
  getRoomTopic,
  isValidPairingCode,
  parseRelayEnvelope,
  sanitizePairingCode,
} from './partnerRelay';
import {
  BUILTIN_MIDI_SONGS,
  encodeMidiFile,
  enhanceMidiDynamics,
  evaluateLearningStep,
  finalizeRecordedNotes,
  parseMidiFile,
  prepareMidiPlayback,
} from './midiParser';

test('shallow remote calibration accepts convex strips and rejects crossing or collapsed corners', () => {
  const strip: QuadCorners = [
    { x: 0.17, y: 0.48 }, { x: 0.77, y: 0.48 },
    { x: 0.85, y: 0.50 }, { x: 0.15, y: 0.50 },
  ];
  for (const [flipX, flipY] of [[false, false], [true, false], [false, true], [true, true]]) {
    const mirror = (point: QuadCorners[number]) => mirrorPreviewPoint(point, flipX, flipY);
    const quad: QuadCorners = [mirror(strip[0]), mirror(strip[1]), mirror(strip[2]), mirror(strip[3])];
    assert.ok(isValidConvexQuad(quad));
    assert.ok(computeUnitToQuadHomography(quad));
  }
  assert.equal(isValidConvexQuad([strip[0], strip[2], strip[1], strip[3]]), false);
  assert.equal(isValidConvexQuad([strip[0], strip[1], strip[1], strip[0]]), false);
});

test('zoomed mouse edits round-trip through every preview orientation', () => {
  const point = { x: 0.25, y: 0.375 };
  const view = { x: 0.125, y: 0.25, zoom: 2 };
  for (const [flipX, flipY, expected] of [
    [false, false, { x: 0.25, y: 0.25 }],
    [true, false, { x: 1.25, y: 0.25 }],
    [false, true, { x: 0.25, y: 0.75 }],
    [true, true, { x: 1.25, y: 0.75 }],
  ] as const) {
    const display = mapPreviewPoint(mirrorPreviewPoint(point, flipX, flipY), view);
    assert.deepEqual(display, expected);
    assert.deepEqual(mirrorPreviewPoint(mapPreviewPoint(display, view, true), flipX, flipY), point);
  }
});

test('rotating only the view preserves piano corner identities and maps edits back to the camera', () => {
  const corners: QuadCorners = [
    { x: 0.125, y: 0.375 }, { x: 0.625, y: 0.375 },
    { x: 0.75, y: 0.5 }, { x: 0.125, y: 0.5 },
  ];
  const view = { x: 0, y: 0.25, zoom: 2 };
  const rotated = { x: 0.5, y: 0.25, zoom: 2, rotate180: true };
  const [ol, or, ur, ul] = corners;
  const turn = (point: QuadCorners[number]) => mirrorPreviewPoint(point, true, true);
  const upsideDown: QuadCorners = [turn(ol), turn(or), turn(ur), turn(ul)];
  assert.equal(isPreviewKeyboardUpsideDown(corners, false, false), false);
  assert.equal(isPreviewKeyboardUpsideDown(upsideDown, false, false), true);
  assert.equal(isPreviewKeyboardUpsideDown(upsideDown, true, true), false);
  const homography = computeUnitToQuadHomography(corners);
  assert.ok(homography);
  const lowNote = applyHomography(homography, { x: 0, y: 0 });
  const highNote = applyHomography(homography, { x: 1, y: 0 });
  assert.ok(mapPreviewPoint(lowNote, view).x < mapPreviewPoint(highNote, view).x);
  assert.ok(mapPreviewPoint(lowNote, rotated).x > mapPreviewPoint(highNote, rotated).x);
  for (const corner of corners) {
    assert.deepEqual(mapPreviewPoint(mapPreviewPoint(corner, rotated), rotated, true), corner);
  }
  assert.deepEqual(mapPreviewPoint({ x: 0.875, y: 0.625 }, rotated, true), { x: 0.0625, y: 0.4375 });
});

test('calibration relay preserves the captured frame orientation or falls back for older phones', () => {
  const corners = [[0.1, 0.2], [0.9, 0.2], [0.9, 0.8], [0.1, 0.8]];
  const parseState = (snapshot: Record<string, unknown>) =>
    parseRelayEnvelope(JSON.stringify({ type: 'calibState', corners, mirrorX: true, ...snapshot }), 'pc');
  const fresh = parseState({ snapshotJpg: 'abc', snapshotMirrorX: false, snapshotMirrorY: true });
  assert.ok(fresh?.kind === 'calibState');
  assert.deepEqual([fresh.payload.snapshotJpg, fresh.payload.snapshotMirrorX, fresh.payload.snapshotMirrorY], ['abc', false, true]);
  const legacy = parseState({ snapshotJpg: 'abc' });
  assert.ok(legacy?.kind === 'calibState');
  assert.deepEqual([legacy.payload.snapshotMirrorX, legacy.payload.snapshotMirrorY], [true, false]);
  const empty = parseState({ snapshotJpg: '' });
  assert.ok(empty?.kind === 'calibState');
  assert.equal(empty.payload.snapshotJpg, undefined);
  assert.equal(parseState({ corners: [[0.1, 'invalid'], ...corners.slice(1)] }), null);
});

test('remote calibration grid prefers the phone layout and falls back to local or default size', () => {
  const envelope = parseRelayEnvelope(JSON.stringify({
    type: 'calibState',
    corners: [[0.1, 0.2], [0.9, 0.2], [0.9, 0.8], [0.1, 0.8]],
    keyboardSize: 88,
  }), 'pc');
  assert.ok(envelope?.kind === 'calibState');
  const renderGrid = (calibState: RemoteCalibrationModalProps['calibState'], keyboardSize?: 61 | 88) =>
    renderToStaticMarkup(createElement(RemoteCalibrationModal, {
      open: true,
      relayStatus: 'connected',
      pairingCode: '12345',
      calibState,
      keyboardSize,
      onSendCommand: () => {},
      onOpenPairing: () => {},
      onClose: () => {},
    }));
  for (const [markup, white, black] of [
    [renderGrid(envelope.payload, 61), 52, 36],
    [renderGrid(null, 88), 52, 36],
    [renderGrid(null), 36, 25],
  ] as const) {
    assert.equal(markup.split('fill="rgba(255,255,255,0.13)"').length - 1, white);
    assert.equal(markup.split('fill="rgba(9,12,18,0.68)"').length - 1, black);
  }
});

test('recording closes remaining held notes at all-notes-off without duplicating prior releases', () => {
  const notes: ReturnType<typeof parseMidiFile>['notes'] = [];
  const held = new Map([
    [21, { startMs: 100, velocity: 0.4 }],
    [60, { startMs: 150, velocity: 0.6 }],
    [108, { startMs: 390, velocity: 0.8 }],
  ]);
  assert.equal(finalizeRecordedNotes(notes, held, 300, [99]), false);
  assert.equal(finalizeRecordedNotes(notes, held, 300, [60]), true);
  assert.equal(finalizeRecordedNotes(notes, held, 400), true);
  assert.deepEqual(notes, [
    { id: 1, midi: 60, startMs: 150, durationMs: 150, velocity: 0.6, hand: 'right' },
    { id: 2, midi: 21, startMs: 100, durationMs: 300, velocity: 0.4, hand: 'left' },
    { id: 3, midi: 108, startMs: 390, durationMs: 60, velocity: 0.8, hand: 'right' },
  ]);
  assert.equal(held.size, 0);
  assert.equal(finalizeRecordedNotes(notes, held, 500), false);
});

test('partnerRelay generates 5-digit codes, round-trips MQTT 3.1.1 packets, and handles handshake envelopes', () => {
  const code = generatePairingCode();
  assert.equal(isValidPairingCode(code), true);
  assert.equal(sanitizePairingCode(' 48-29199 '), '48291');
  assert.equal(isValidPairingCode('1234'), false);
  assert.equal(getRoomTopic('48291'), 'paperpiano/v1/room/48291');

  const conn = buildMqttConnectPacket('pp_test_1', 45);
  assert.equal(conn[0], 0x10);
  const sub = buildMqttSubscribePacket(1, 'paperpiano/v1/room/48291');
  assert.equal(sub[0], 0x82);

  const handshakeJson = JSON.stringify({
    type: 'hello',
    role: 'android',
    code: '48291',
    senderId: 'pp_android_1',
    timestampMs: 12345,
  });
  const pub = buildMqttPublishPacket('paperpiano/v1/room/48291', handshakeJson);
  const decoded = decodeMqttPackets(pub);
  assert.equal(decoded.publishes.length, 1);
  assert.equal(decoded.publishes[0].topic, 'paperpiano/v1/room/48291');

  // Remote sender passes; own echo is ignored
  const env = parseRelayEnvelope(decoded.publishes[0].payload, 'pp_pc_99');
  assert.ok(env && env.kind === 'handshake');
  assert.equal(env.payload.role, 'android');
  assert.equal(parseRelayEnvelope(decoded.publishes[0].payload, 'pp_android_1'), null);

  // MIDI noteOn inside relay envelope decodes properly
  const noteJson = JSON.stringify({
    type: 'noteOn',
    midi: 64,
    velocity: 0.9,
    senderId: 'pp_android_1',
    timestampMs: 2000,
  });
  const noteEnv = parseRelayEnvelope(noteJson, 'pp_pc_99');
  assert.ok(noteEnv && noteEnv.kind === 'midi' && noteEnv.message.type === 'noteOn');
  assert.equal(noteEnv.message.midi, 64);
});

test('calibration relay accepts both keyboard sizes and ignores missing or invalid sizes', () => {
  const corners = [[0.1, 0.2], [0.9, 0.2], [0.9, 0.8], [0.1, 0.8]];
  for (const [keyboardSize, expected] of [[61, 61], [88, 88], [undefined, undefined], [76, undefined], ['88', undefined]]) {
    const envelope = parseRelayEnvelope(JSON.stringify({ type: 'calibState', corners, keyboardSize }), 'pc');
    assert.ok(envelope?.kind === 'calibState');
    assert.equal(envelope.payload.keyboardSize, expected);
  }
  assert.equal(parseRelayEnvelope(JSON.stringify({ type: 'calibState', corners: [], keyboardSize: 88 }), 'pc'), null);
});

test('buildAllTileSvgFiles generates separate 1:1 mm paper-sized SVG files per sheet (e.g. 2x A3)', () => {
  const layout600A3 = computePrintLayout(600, 'A3');
  assert.equal(layout600A3.tiles.length, 2);
  // Consecutive sheets must overlap by exactly overlapMm (12 mm) for millimeter-accurate gluing
  const tile0End = layout600A3.tiles[0].xOffsetMm + layout600A3.tiles[0].sliceWidthMm;
  assert.equal(tile0End - layout600A3.tiles[1].xOffsetMm, layout600A3.overlapMm);
  assert.equal(
    layout600A3.tiles[1].xOffsetMm + layout600A3.tiles[1].sliceWidthMm,
    layout600A3.totalWidthMm
  );

  const files = buildAllTileSvgFiles(layout600A3, '<rect x="0" y="0" width="600" height="120" />');
  assert.equal(files.length, 2);
  assert.equal(files[0].fileName, 'PaperPiano-61Tasten-600mm-A3-Seite-1-von-2.svg');
  assert.equal(files[1].fileName, 'PaperPiano-61Tasten-600mm-A3-Seite-2-von-2.svg');

  // Both files must have exact physical A3 landscape paper dimensions (420mm x 297mm)
  for (const f of files) {
    assert.ok(f.svgContent.includes('width="420mm" height="297mm"'));
    assert.ok(f.svgContent.includes('clipPath'));
    assert.ok(f.svgContent.includes('Kleberand'));
  }
  assert.ok(files[0].svgContent.includes('Seite 2 hier aufkleben'));
  assert.ok(files[1].svgContent.includes('an Seite 1 anlegen'));

  // Single-sheet 348mm A3 produces 1 standalone file without multi-page suffix
  const layout348A3 = computePrintLayout(348, 'A3');
  const singleFiles = buildAllTileSvgFiles(layout348A3, '<rect />');
  assert.equal(singleFiles.length, 1);
  assert.equal(singleFiles[0].fileName, 'PaperPiano-61Tasten-348mm-A3.svg');
});

test('partnerVisualizer parses MIDI LAN messages and projects falling notes accurately', () => {
  const encoded = serializePartnerMessage({
    type: 'noteOn',
    midi: 60,
    velocity: 0.85,
    timestampMs: 1000,
  });
  const parsed = parsePartnerMessage(encoded);
  assert.deepEqual(parsed, { type: 'noteOn', midi: 60, velocity: 0.85, timestampMs: 1000 });
  assert.equal(parsePartnerMessage('{"type":"noteOn","midi":200}'), null);
  assert.equal(parsePartnerMessage('invalid-json'), null);

  const score = buildConcertDemoScore();
  assert.ok(score.notes.length >= 64);
  assert.ok(score.loopDurationMs > 10000);

  // Note starting at 1000ms, duration 500ms, lookahead 2000ms, strikeY = 400
  const approaching = computeFallingNoteRectY(1000, 500, 0, 400, 2000);
  assert.ok(approaching);
  assert.equal(approaching.isStriking, false);
  assert.equal(approaching.yBottom, 200);
  assert.equal(approaching.yTop, 100);

  // At playhead 1200ms, note is actively striking the keybed
  const striking = computeFallingNoteRectY(1000, 500, 1200, 400, 2000);
  assert.ok(striking);
  assert.equal(striking.isStriking, true);
  assert.equal(striking.yBottom, 400);
});

test('computePrintLayout produces exact mm key width and single/multi-page A4/A3 tiles', () => {
  // Single A3 sheet at 348mm fits on 1 tile
  const a3Compact = computePrintLayout(348, 'A3');
  assert.equal(a3Compact.keyboardLengthMm, 348);
  assert.ok(Math.abs(a3Compact.whiteKeyWidthMm - 348 / 36) < 1e-6);
  assert.equal(a3Compact.tiles.length, 1);

  // Real grand piano scale 846mm -> 23.5mm white key width, tiles cleanly across A4 sheets
  const grandA4 = computePrintLayout(846, 'A4');
  assert.equal(grandA4.keyboardLengthMm, 846);
  assert.ok(Math.abs(grandA4.whiteKeyWidthMm - 23.5) < 1e-6);
  assert.ok(grandA4.tiles.length >= 4, `Expected >= 4 A4 tiles, got ${grandA4.tiles.length}`);
  // Final tile reaches the right edge of totalWidthMm
  const lastTile = grandA4.tiles[grandA4.tiles.length - 1];
  assert.ok(lastTile.xOffsetMm + lastTile.sliceWidthMm >= grandA4.totalWidthMm - 0.5);

  // Clamping out-of-range values
  assert.equal(computePrintLayout(50, 'A4').keyboardLengthMm, 200);
  assert.equal(computePrintLayout(5000, 'A3').keyboardLengthMm, 1500);
});

test('88-key print layouts preserve physical scale, sheet bounds and overlap', () => {
  const grand = computePrintLayout(1222, 'A4', 12, 88);
  assert.equal(grand.keyboardSize, 88);
  assert.equal(grand.whiteKeyCount, 52);
  assert.equal(grand.whiteKeyWidthMm, 23.5);
  assert.equal(grand.tiles.length, 5);
  for (const [index, tile] of grand.tiles.entries()) {
    if (index > 0) {
      const previous = grand.tiles[index - 1];
      assert.equal(previous.xOffsetMm + previous.sliceWidthMm - tile.xOffsetMm, 12);
    }
  }
  const last = grand.tiles.at(-1)!;
  assert.equal(last.xOffsetMm + last.sliceWidthMm, grand.totalWidthMm);
  assert.equal(getKeyboardLengthPresets(88).at(-1)?.mm, 1222);
  assert.equal(getKeyboardLengthPresets(61).at(-1)?.mm, 846);
  assert.equal(computePrintLayout(348, 'A3', 12, 88).tiles.length, 1);
  assert.equal(computePrintLayout(Number.NaN, 'A3', 12, 88).keyboardLengthMm, 348);
  const maximum = computePrintLayout(1500, 'A4', 12, 88);
  assert.ok(maximum.totalHeightMm <= maximum.paper.heightMm - 2 * maximum.paper.marginMm);
  const [page] = buildAllTileSvgFiles(grand, '');
  assert.equal(page.fileName, 'PaperPiano-88Tasten-1222mm-A4-Seite-1-von-5.svg');
  assert.match(page.svgContent, /88 Tasten/);
});

test('88-key geometry covers A0 to C8 and hit-tests every key center', () => {
  assert.equal(KEYBOARD_88.length, 88);
  assert.equal(WHITE_KEYS_88.length, 52);
  assert.equal(BLACK_KEYS_88.length, 36);
  assert.equal(KEYBOARD_88[0].name, 'A0');
  assert.equal(KEYBOARD_88[0].midi, 21);
  assert.equal(KEYBOARD_88.at(-1)?.name, 'C8');
  assert.equal(KEYBOARD_88.at(-1)?.midi, 108);
  assert.equal(getKeyboardSpec(61).keys, KEYBOARD_61);
  for (const key of KEYBOARD_88) {
    const center = (key.u0 + key.u1) / 2;
    assert.equal(hitTestKeyboard(center, key.isBlack ? 0.2 : 0.85, 88), key);
    if (key.isBlack) assert.equal(hitTestKeyboard(center, 0.85, 88)?.isBlack, false);
  }
  assert.equal(hitTestKeyboard(0, 1, 88)?.midi, 21);
  assert.equal(hitTestKeyboard(1, 1, 88)?.midi, 108);
  assert.equal(hitTestKeyboard(1.01, 0, 88), null);
  assert.equal(hitTestKeyboard(0.5, NaN, 88), null);
});

test('tap detector remaps and releases notes when keyboard size changes', () => {
  const detector = new HybridTapDetector({ keyboardSize: 88 });
  const sample = { id: 0, u: 0.001, v: 0.8, z: 0.45, timestampMs: 0 };
  assert.deepEqual(detector.processFrame([sample]), []);
  const [noteOn] = detector.processFrame([{ ...sample, z: 0.01, timestampMs: 25 }]);
  assert.equal(noteOn.midi, 21);
  const [noteOff] = detector.updateConfig({ keyboardSize: 61 });
  assert.equal(noteOff.type, 'noteOff');
  assert.equal(noteOff.midi, 21);
  assert.deepEqual(detector.getActiveNotes(), []);
  detector.processFrame([{ ...sample, timestampMs: 100 }]);
  const [remapped] = detector.processFrame([{ ...sample, z: 0.01, timestampMs: 125 }]);
  assert.equal(remapped.midi, 36);
});

test('visualizer offers light and dark palettes, chromatic colors and four bar styles', () => {
  assert.equal(filterVisualizerThemes(true).length, 4);
  assert.equal(filterVisualizerThemes(false).length, 7);
  for (const [id, theme] of Object.entries(VISUALIZER_THEMES)) {
    assert.equal(theme.id, id);
    assert.match(theme.strikeLine, /^#[0-9a-f]{6}$/i);
  }
  const prism = VISUALIZER_THEMES['rainbow-prism'];
  assert.notEqual(getNoteColors(prism, 60, 'right').primary, getNoteColors(prism, 61, 'right').primary);
  assert.equal(getNoteColors(prism, 60, 'right').primary, getNoteColors(prism, 72, 'right').primary);
  assert.deepEqual(Object.keys(VISUALIZER_NOTE_STYLES), ['glossy', 'neon-outline', 'glass', 'flat-minimal']);
});

test('stage effects emit bounded, intensity-scaled bursts and expire', () => {
  assert.deepEqual(Object.keys(VISUALIZER_EFFECTS), ['sparks', 'fireworks', 'smoke', 'ripples', 'flames', 'petals', 'beams', 'none']);
  for (const effect of ['fireworks', 'smoke', 'ripples', 'flames', 'petals', 'beams'] as const) {
    const spawn = (intensity: number) => createStageBurst(effect, 120, 240, '#AA22BB', 1, intensity, () => 0.5);
    const [first, ...others] = spawn(1.8);
    assert.ok(others.length > 0);
    assert.ok(spawn(1.8).length > spawn(0.3).length);
    assert.deepEqual(spawn(100), spawn(1.8));
    assert.deepEqual(spawn(NaN), []);
    assert.equal(first.effect, effect);
    assert.equal(first.tint, '#AA22BB');
    assert.equal(first.y, 240);
    const stepped = advanceStageParticle(first, 8)!;
    assert.equal(stepped.age, 8);
    if (effect === 'fireworks') assert.ok(stepped.vy > first.vy);
    if (effect === 'smoke' || effect === 'flames') assert.ok(stepped.y < first.y);
    if (effect === 'beams' || effect === 'ripples') assert.equal(stepped.y, first.y);
    assert.equal(advanceStageParticle(first, 1000), null);
  }
  assert.deepEqual(createStageBurst('none', 0, 0, '#000', 1, 1), []);
  assert.deepEqual(createStageBurst('sparks', 0, 0, '#000', 1, 1), []);
});

test('61-key geometry covers C2 (36) to C7 (96) with 36 white and 25 black keys', () => {
  assert.equal(KEYBOARD_61.length, 61);
  assert.equal(WHITE_KEYS_61.length, 36);
  assert.equal(BLACK_KEYS_61.length, 25);
  assert.equal(KEYBOARD_61[0].midi, MIDI_MIN);
  assert.equal(KEYBOARD_61[0].name, 'C2');
  assert.equal(KEYBOARD_61[KEYBOARD_61.length - 1].midi, MIDI_MAX);
  assert.equal(KEYBOARD_61[KEYBOARD_61.length - 1].name, 'C7');
  assert.equal(midiToNoteName(60), 'C4');
  assert.equal(midiToNoteName(61), 'C#4');
});

test('hitTestKeyboard61 gives black keys higher priority in upper half and white keys in lower half', () => {
  // C#4 (MIDI 61) sits between C4 (white index 14) and D4 (white index 15)
  const cSharp4 = BLACK_KEYS_61.find((k) => k.midi === 61);
  assert.ok(cSharp4, 'C#4 must exist');
  const midU = (cSharp4.u0 + cSharp4.u1) / 2;

  const upperHit = hitTestKeyboard61(midU, 0.30);
  assert.equal(upperHit?.midi, 61);

  const lowerHit = hitTestKeyboard61(midU, 0.85);
  assert.ok(lowerHit && !lowerHit.isBlack, 'Lower half must hit a white key');
  assert.ok(lowerHit.midi === 60 || lowerHit.midi === 62);

  assert.equal(hitTestKeyboard61(-0.1, 0.5), null);
  assert.equal(hitTestKeyboard61(0.5, 1.2), null);
});

test('formatActiveNotes sorts ascending and formats chords cleanly', () => {
  assert.equal(formatActiveNotes([]), '—');
  assert.equal(formatActiveNotes([67, 60, 64, 60]), 'C4 + E4 + G4');
});

test('3x3 projective homography maps unit square to tilted quad and round-trips via inverse', () => {
  const quad: QuadCorners = [
    { x: 120, y: 200 },
    { x: 1180, y: 220 },
    { x: 1260, y: 720 },
    { x: 60, y: 700 },
  ];
  assert.equal(isValidConvexQuad(quad), true);
  assert.equal(isValidConvexQuad(DEFAULT_NORMALIZED_QUAD), true);

  const H = computeUnitToQuadHomography(quad);
  assert.ok(H, 'Homography matrix must be solvable');
  const Hinv = invertHomography(H);
  assert.ok(Hinv, 'Inverse homography must exist');

  const testPoints = [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
    { x: 0.42, y: 0.35 },
    { x: 0.83, y: 0.77 },
  ];

  for (const pt of testPoints) {
    const projected = applyHomography(H, pt);
    const recovered = applyHomography(Hinv, projected);
    assert.ok(Math.abs(recovered.x - pt.x) < 1e-5, `u mismatch: ${recovered.x} vs ${pt.x}`);
    assert.ok(Math.abs(recovered.y - pt.y) < 1e-5, `v mismatch: ${recovered.y} vs ${pt.y}`);
  }
});

test('shallow keyboard trapezoid projects far contacts with lower vertical scale', () => {
  const quad: QuadCorners = [
    { x: 0.30, y: 0.48 }, { x: 0.76, y: 0.48 },
    { x: 0.92, y: 0.54 }, { x: 0.08, y: 0.54 },
  ];
  assert.equal(isValidConvexQuad(quad), true);
  assert.equal(isValidConvexQuad([quad[0], quad[2], quad[1], quad[3]]), false);
  assert.equal(isValidConvexQuad(quad.map(p => ({ x: p.x, y: 0.5 + p.y / 100 })) as unknown as QuadCorners), false);
  assert.equal(isValidConvexQuad([{ x: NaN, y: 0.48 }, quad[1], quad[2], quad[3]]), false);

  const H = computeUnitToQuadHomography(quad);
  assert.ok(H);
  const inverse = invertHomography(H);
  assert.ok(inverse);
  const farTip = applyHomography(H, { x: 0.4, y: 0.15 });
  const nearTip = applyHomography(H, { x: 0.4, y: 0.9 });
  const far = projectFingertipToKeyboard(H, inverse, farTip, 0.04, 30);
  const near = projectFingertipToKeyboard(H, inverse, nearTip, 0.04, 30);
  const overhead = projectFingertipToKeyboard(H, inverse, farTip, 0.04, 90);
  assert.ok(far.verticalScale < near.verticalScale);
  assert.ok(far.v > overhead.v && far.v <= 0.22);
  assert.ok(Math.abs(far.u - 0.4) < 1e-8);
  assert.ok(Math.abs(overhead.v - 0.15) < 1e-8);
});

test('compressed black-key taps need less impulse and hold through small depth jitter', () => {
  const black = BLACK_KEYS_88[12];
  const u = (black.u0 + black.u1) / 2;
  const sample = { id: 1, u, v: black.v1 - 0.01, z: 0.153, timestampMs: 100 };
  const touch = { ...sample, z: 0.149, timestampMs: 120 };
  const detector = new HybridTapDetector({ keyboardSize: 88, sensitivity: 0.5 });
  assert.deepEqual(detector.processFrame([sample]), []);
  assert.deepEqual(detector.processFrame([touch]), []);
  detector.reset();
  assert.deepEqual(detector.processFrame([{ ...sample, verticalScale: 0.35 }]), []);
  assert.equal(detector.processFrame([{ ...touch, verticalScale: 0.35 }])[0]?.midi, black.midi);
  assert.deepEqual(detector.processFrame([{ ...touch, z: 0.22, v: black.v1 + 0.01, timestampMs: 140, verticalScale: 0.35 }]), []);
  assert.equal(detector.processFrame([{ ...touch, z: 0.30, timestampMs: 160, verticalScale: 0.35 }])[0]?.type, 'noteOff');
  assert.deepEqual(detector.processFrame([]), []);
});

test('HybridTapDetector triggers on downward impulse, enforces 40ms debounce, and respects sustain', () => {
  const detector = new HybridTapDetector({
    sensitivity: 0.7,
    debounceMs: 40,
    maxPolyphony: 10,
    micTriggerEnabled: false,
    sustainEnabled: false,
  });

  // C4 white key center u ~ 14.5 / 36
  const uC4 = 14.5 / 36;
  const vLower = 0.82;

  // Frame 0: hovering above paper
  assert.deepEqual(
    detector.processFrame([{ id: 1, u: uC4, v: vLower, z: 0.45, timestampMs: 100 }]),
    []
  );

  // Frame 1: swift downward tap onto paper
  const strikeEvents = detector.processFrame([
    { id: 1, u: uC4, v: vLower, z: 0.04, timestampMs: 120 },
  ]);
  assert.equal(strikeEvents.length, 1);
  assert.equal(strikeEvents[0].type, 'noteOn');
  assert.equal(strikeEvents[0].midi, 60);
  assert.equal(strikeEvents[0].source, 'visual');

  // Frame 2: lifting finger triggers noteOff
  const liftEvents = detector.processFrame([
    { id: 1, u: uC4, v: vLower, z: 0.35, timestampMs: 140 },
  ]);
  assert.equal(liftEvents.length, 1);
  assert.equal(liftEvents[0].type, 'noteOff');
  assert.equal(liftEvents[0].midi, 60);

  // Frame 3: bounce within 40ms debounce (150 - 120 = 30ms < 40ms) is ignored
  const bounceEvents = detector.processFrame([
    { id: 1, u: uC4, v: vLower, z: 0.03, timestampMs: 150 },
  ]);
  assert.equal(bounceEvents.length, 0);

  // Frame 4: enable sustain, tap again after debounce, then lift -> note stays held until sustain off
  detector.updateConfig({ sustainEnabled: true });
  detector.processFrame([{ id: 1, u: uC4, v: vLower, z: 0.40, timestampMs: 170 }]);
  const secondStrike = detector.processFrame([
    { id: 1, u: uC4, v: vLower, z: 0.02, timestampMs: 195 },
  ]);
  assert.equal(secondStrike[0]?.type, 'noteOn');

  const liftWhileSustained = detector.processFrame([
    { id: 1, u: uC4, v: vLower, z: 0.42, timestampMs: 220 },
  ]);
  assert.equal(liftWhileSustained.length, 0);
  assert.deepEqual(detector.getActiveNotes(), [60]);

  const releaseSustain = detector.updateConfig({ sustainEnabled: false });
  assert.equal(releaseSustain.length, 1);
  assert.equal(releaseSustain[0].type, 'noteOff');
  assert.equal(releaseSustain[0].midi, 60);
});

test('parseSoundFont2 parses valid RIFF/sfbk buffer and rejects invalid inputs', () => {
  assert.throws(() => parseSoundFont2(new ArrayBuffer(8)), /Ungültige SF2-Datei/);

  // Build minimal valid RIFF sfbk buffer with INFO/INAM, sdta/smpl, and pdta/phdr + shdr
  const writeStr = (buf: Uint8Array, offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) buf[offset + i] = str.charCodeAt(i);
  };

  const makeChunk = (id: string, payload: Uint8Array): Uint8Array => {
    const pad = payload.length & 1;
    const out = new Uint8Array(8 + payload.length + pad);
    writeStr(out, 0, id);
    new DataView(out.buffer).setUint32(4, payload.length, true);
    out.set(payload, 8);
    return out;
  };

  const makeList = (listType: string, chunks: Uint8Array[]): Uint8Array => {
    const bodyLen = 4 + chunks.reduce((s, c) => s + c.length, 0);
    const body = new Uint8Array(bodyLen);
    writeStr(body, 0, listType);
    let cursor = 4;
    for (const c of chunks) {
      body.set(c, cursor);
      cursor += c.length;
    }
    return makeChunk('LIST', body);
  };

  const inamBytes = new TextEncoder().encode('Test Grand\0');
  const infoList = makeList('INFO', [makeChunk('INAM', inamBytes)]);

  const smplBytes = new Uint8Array(64);
  new DataView(smplBytes.buffer).setInt16(0, 16384, true);
  const sdtaList = makeList('sdta', [makeChunk('smpl', smplBytes)]);

  // 2 phdr records (1 preset + EOP) = 76 bytes
  const phdr = new Uint8Array(76);
  writeStr(phdr, 0, 'Konzertfluegel');
  const phdrView = new DataView(phdr.buffer);
  phdrView.setUint16(20, 0, true); // preset 0
  phdrView.setUint16(22, 0, true); // bank 0
  writeStr(phdr, 38, 'EOP');

  // 2 shdr records (1 sample + EOS) = 92 bytes
  const shdr = new Uint8Array(92);
  writeStr(shdr, 0, 'PianoC4');
  const shdrView = new DataView(shdr.buffer);
  shdrView.setUint32(20, 0, true);
  shdrView.setUint32(24, 32, true);
  shdrView.setUint32(36, 44100, true);
  shdrView.setUint8(40, 60);
  writeStr(shdr, 46, 'EOS');

  const pdtaList = makeList('pdta', [makeChunk('phdr', phdr), makeChunk('shdr', shdr)]);

  const bodyLen = 4 + infoList.length + sdtaList.length + pdtaList.length;
  const riff = new Uint8Array(8 + bodyLen);
  writeStr(riff, 0, 'RIFF');
  new DataView(riff.buffer).setUint32(4, bodyLen, true);
  writeStr(riff, 8, 'sfbk');
  let p = 12;
  riff.set(infoList, p); p += infoList.length;
  riff.set(sdtaList, p); p += sdtaList.length;
  riff.set(pdtaList, p);

  const parsed = parseSoundFont2(riff.buffer, 'Fallback.sf2');
  assert.equal(parsed.name, 'Test Grand');
  assert.equal(parsed.presets.length, 1);
  assert.equal(parsed.presets[0].name, 'Konzertfluegel');
  assert.equal(parsed.samples.length, 1);
  assert.equal(parsed.samples[0].originalPitch, 60);
  assert.ok(Math.abs(parsed.pcmSamples[0] - 0.5) < 1e-4);
});

test('buildZipArchive produces valid PKZIP signature and CRC32 matches IEEE standard', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);

  const zip = buildZipArchive([
    { path: 'gradlew', content: '#!/bin/sh\necho ok\n', executable: true },
    { path: 'app/build.gradle.kts', content: 'plugins { id("com.android.application") }\n' },
  ]);

  const view = new DataView(zip.buffer);
  assert.equal(view.getUint32(0, true), 0x04034b50); // PK\x03\x04
  // End of central directory at zip.length - 22
  assert.equal(view.getUint32(zip.length - 22, true), 0x06054b50); // PK\x05\x06
  assert.equal(view.getUint16(zip.length - 12, true), 2); // 2 entries
});

test('encodeMidiFile & parseMidiFile round-trip valid SMF Format 0 binary and built-in songs fit 61 keys', () => {
  const sampleNotes = [
    { id: 1, midi: 48, startMs: 0, durationMs: 500, velocity: 0.72, hand: 'left' as const },
    { id: 2, midi: 60, startMs: 0, durationMs: 500, velocity: 0.85, hand: 'right' as const },
    { id: 3, midi: 64, startMs: 500, durationMs: 400, velocity: 0.8, hand: 'right' as const },
    { id: 4, midi: 67, startMs: 1000, durationMs: 600, velocity: 0.9, hand: 'right' as const },
  ];

  const encoded = encodeMidiFile(sampleNotes, 'Test Aufnahme', 120);
  // Check MThd & MTrk signatures
  assert.equal(String.fromCharCode(...encoded.slice(0, 4)), 'MThd');
  assert.equal(String.fromCharCode(...encoded.slice(14, 18)), 'MTrk');

  const decoded = parseMidiFile(encoded.buffer, 'Fallback.mid');
  assert.equal(decoded.title, 'Test Aufnahme');
  assert.equal(decoded.bpm, 120);
  assert.equal(decoded.notes.length, 4);
  assert.deepEqual(
    decoded.notes.map((n) => n.midi),
    [48, 60, 64, 67]
  );
  // Relative spacing between note 1 (0ms) and note 4 (1000ms) is preserved accurately
  assert.ok(Math.abs((decoded.notes[3].startMs - decoded.notes[0].startMs) - 1000) <= 15);
  assert.equal(decoded.notes[0].hand, 'left');
  assert.equal(decoded.notes[1].hand, 'right');

  // Invalid buffers throw cleanly
  assert.throws(() => parseMidiFile(new ArrayBuffer(8)), /Ungültige MIDI-Datei/);

  // All 5 built-in songs construct valid 61-key notes
  assert.equal(BUILTIN_MIDI_SONGS.length, 5);
  for (const spec of BUILTIN_MIDI_SONGS) {
    const song = spec.build();
    assert.ok(song.notes.length >= 20, `${spec.id} should have >= 20 notes`);
    assert.ok(song.durationMs > 2000);
    for (const n of song.notes) {
      assert.ok(n.midi >= MIDI_MIN && n.midi <= MIDI_MAX, `${spec.id} note ${n.midi} out of 61-key range`);
    }
  }
});

test('voice dynamics map pianissimo to fortissimo through gain, timbre and attack', () => {
  const pp = computeVoiceDynamics(24 / 127);
  const ff = computeVoiceDynamics(114 / 127);
  assert.ok(pp.amplitude < ff.amplitude / 10);
  assert.ok(pp.cutoffScale < ff.cutoffScale);
  assert.ok(pp.attackScale > ff.attackScale);
  const concert = computeVoiceDynamics(1, 'concert');
  assert.ok(concert.amplitude > computeVoiceDynamics(1).amplitude);
  assert.ok(concert.cutoffScale > computeVoiceDynamics(1, 'soft').cutoffScale);
  assert.deepEqual(computeVoiceDynamics(0.42, 'flat'), { amplitude: 0.42, cutoffScale: 1, attackScale: 1 });
  for (const profile of Object.keys(DYNAMICS_PROFILES) as (keyof typeof DYNAMICS_PROFILES)[]) {
    assert.equal(computeVoiceDynamics(0, profile).amplitude, 0);
    assert.equal(computeVoiceDynamics(NaN, profile).amplitude, 0);
    let previous = 0;
    for (let step = 1; step <= 127; step++) {
      const amplitude = computeVoiceDynamics(step / 127, profile).amplitude;
      assert.ok(amplitude > previous);
      previous = amplitude;
    }
  }
});

test('MIDI roundtrip preserves all velocity steps and folds pitches only for the selected keyboard', () => {
  const notes = Array.from({ length: 127 }, (_, index) => ({
    id: index + 1, midi: index % 2 ? 108 : 21, startMs: index * 250, durationMs: 100,
    velocity: (index + 1) / 127, hand: index % 2 ? 'right' as const : 'left' as const,
  }));
  const parsed = parseMidiFile(encodeMidiFile(notes).buffer);
  assert.deepEqual(parsed.notes.map((note) => note.velocity), notes.map((note) => note.velocity));
  assert.deepEqual(parsed.notes.map((note) => note.midi), notes.map((note) => note.midi));
  assert.equal(prepareMidiPlayback(parsed, 88, true), parsed);
  const compact = prepareMidiPlayback(parsed, 61, true);
  assert.equal(compact.notes[0].midi, 45);
  assert.equal(compact.notes[1].midi, 96);
  assert.equal(compact.notes[0].velocity, 1 / 127);
});

test('MIDI expression adds subtle deterministic voicing only to near-uniform performances', () => {
  const notes = Array.from({ length: 12 }, (_, index) => ({
    id: index + 1, midi: index % 2 ? 67 : 48, startMs: Math.floor(index / 2) * 250, durationMs: 150,
    velocity: 0.6, hand: index % 2 ? 'right' as const : 'left' as const,
  }));
  const song = { title: 'Flat', bpm: 120, durationMs: 3000, trackCount: 2, notes };
  const voiced = prepareMidiPlayback(song, 88, true).notes;
  assert.deepEqual(enhanceMidiDynamics(notes), voiced);
  assert.equal(prepareMidiPlayback(song, 88, false), song);
  for (const [index, note] of voiced.entries()) {
    const { velocity, ...rest } = note;
    assert.ok(Math.abs(velocity - 0.6) <= 10 / 127);
    assert.deepEqual({ ...rest, velocity: 0.6 }, notes[index]);
    if (note.hand === 'right') assert.ok(velocity > voiced[index - 1].velocity);
  }
  const expressive = notes.map((note, index) => ({ ...note, velocity: index % 2 ? 0.85 : 0.35 }));
  assert.equal(enhanceMidiDynamics(expressive), expressive);
  const invalid = notes.map((note, index) => ({ ...note, velocity: index ? 0.6 : NaN }));
  assert.equal(enhanceMidiDynamics(invalid), invalid);
  assert.deepEqual(enhanceMidiDynamics([]), []);
});

test('evaluateLearningStep identifies waiting keys, upcoming light-up glow, and accompaniment hand', () => {
  const notes = [
    { id: 1, midi: 48, startMs: 1000, durationMs: 500, velocity: 0.7, hand: 'left' as const },
    { id: 2, midi: 64, startMs: 1000, durationMs: 500, velocity: 0.85, hand: 'right' as const },
    { id: 3, midi: 67, startMs: 1500, durationMs: 400, velocity: 0.85, hand: 'right' as const },
  ];

  // Practicing right hand at playhead 1000ms: right-hand E4 waits, G4 glows upcoming, left-hand C3 auto-plays
  const rightOnly = evaluateLearningStep(notes, 1000, 'right', new Set());
  assert.deepEqual(rightOnly.waitingNotes.map((n) => n.midi), [64]);
  assert.deepEqual(rightOnly.upcomingNotes.map((n) => n.midi), [67]);
  assert.deepEqual(rightOnly.autoPlayNotes.map((n) => n.midi), [48]);

  // Once E4 (id 2) is played/completed, no waiting notes remain at 1000ms
  const afterHit = evaluateLearningStep(notes, 1000, 'right', new Set([2]));
  assert.equal(afterHit.waitingNotes.length, 0);
  assert.deepEqual(afterHit.upcomingNotes.map((n) => n.midi), [67]);

  // Practicing both hands requires both C3 and E4 at 1000ms with no accompaniment auto-play
  const bothHands = evaluateLearningStep(notes, 1000, 'both', new Set());
  assert.deepEqual(bothHands.waitingNotes.map((n) => n.midi), [48, 64]);
  assert.equal(bothHands.autoPlayNotes.length, 0);
});
