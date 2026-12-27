import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NvrClient,
  encodeQuery,
  formatDate,
  formatNvrTime,
  pad2,
  parseChannelTitles,
  parseKeyValues,
  parseLocalTime,
  parseMediaFileList,
} from '../src/nvr.js';

test('small formatting helpers', () => {
  assert.equal(pad2(3), '03');
  assert.equal(pad2(12), '12');
  assert.equal(pad2('7'), '07');
  const d = new Date(2026, 0, 5, 7, 8, 9);
  assert.equal(formatNvrTime(d), '2026-01-05 07:08:09');
  assert.equal(formatDate(d), '2026-01-05');
  assert.equal(formatNvrTime('2026-01-05T07:08:09'), '2026-01-05 07:08:09');
  assert.equal(formatDate('2026-01-05T23:59:59'), '2026-01-05');
});

test('parseLocalTime reads local wall-clock strings and rejects junk', () => {
  const withSeconds = parseLocalTime('2026-12-27 09:05:07');
  assert.ok(withSeconds instanceof Date);
  assert.equal(withSeconds.getFullYear(), 2026);
  assert.equal(withSeconds.getMonth(), 11);
  assert.equal(withSeconds.getDate(), 27);
  assert.equal(withSeconds.getHours(), 9);
  assert.equal(withSeconds.getMinutes(), 5);
  assert.equal(withSeconds.getSeconds(), 7);

  const withoutSeconds = parseLocalTime('2026-12-27T09:05');
  assert.equal(withoutSeconds.getSeconds(), 0);
  assert.equal(withoutSeconds.getTime(), new Date(2026, 11, 27, 9, 5, 0).getTime());

  const passThrough = new Date(2026, 4, 1, 12, 0, 0);
  assert.equal(parseLocalTime(passThrough), passThrough);
  assert.equal(parseLocalTime('not a date'), null);
  assert.equal(parseLocalTime(''), null);
  assert.equal(parseLocalTime(null), null);
});

test('encodeQuery encodes primitives, arrays and skips empties', () => {
  assert.equal(
    encodeQuery({
      action: 'findFile',
      object: '42',
      'condition.Channel': 3,
      'condition.Types[0]': 'dav',
      missing: undefined,
      empty: null,
      label: 'a b&c=d',
    }),
    'action=findFile&object=42&condition.Channel=3&condition.Types%5B0%5D=dav&label=a%20b%26c%3Dd',
  );
  assert.equal(encodeQuery({ list: ['x', 'y z'], single: 'ok' }), 'list=x&list=y%20z&single=ok');
  assert.equal(encodeQuery(), '');
});

test('parseKeyValues handles magicBox.cgi responses', () => {
  assert.deepEqual(
    parseKeyValues('type=CP-UNR-216F1-V3\r\nversion=6.6.10\nserialNo=ABC123\nignored line\n=emptykey\nkey=value=with=equals\n'),
    { type: 'CP-UNR-216F1-V3', version: '6.6.10', serialNo: 'ABC123', key: 'value=with=equals' },
  );
  assert.deepEqual(parseKeyValues(null), {});
});

test('parseChannelTitles maps NVR config entries and decodes percent escapes', () => {
  const text = [
    'table.ChannelTitle[0].Name=Main%20Gate',
    'table.ChannelTitle[1].Name=Parking Entry',
    'table.ChannelTitle[2].Name=Bad%E0%A4%A',
    'table.ChannelTitle[15].Name=Service Entry',
    'table.ChannelTitle[16].Name=Out of range',
    'table.ChannelTitle[3].Name=Reception',
    'other=value',
  ].join('\n');
  const titles = parseChannelTitles(text, 16);
  assert.equal(titles.length, 16);
  assert.equal(titles[0], 'Main Gate');
  assert.equal(titles[1], 'Parking Entry');
  assert.equal(titles[2], 'Bad%E0%A4%A'); // invalid escape stays as-is
  assert.equal(titles[3], 'Reception');
  assert.equal(titles[15], 'Service Entry');
  assert.equal(titles[4], null);
});

test('parseMediaFileList extracts recording entries', () => {
  const text = [
    'found=2',
    'items[0].Channel=0',
    'items[0].StartTime=2026-12-27 09:00:00',
    'items[0].EndTime=2026-12-27 09:30:00',
    'items[0].FilePath=/mnt/dav/...',
    'items[0].Type=dav',
    'items[0].Length=123456',
    'items[1].StartTime=2026-12-27 10:00:00',
    'items[1].EndTime=2026-12-27 11:00:00',
    'items[1].FilePath=/mnt/dav/...',
  ].join('\n');
  const parsed = parseMediaFileList(text);
  assert.equal(parsed.found, 2);
  assert.equal(parsed.files.length, 2);
  assert.equal(parsed.files[0].StartTime, '2026-12-27 09:00:00');
  assert.equal(parsed.files[0].FilePath, '/mnt/dav/...');
  assert.equal(parsed.files[1].EndTime, '2026-12-27 11:00:00');

  const empty = parseMediaFileList('found=0');
  assert.deepEqual(empty, { found: 0, files: [] });
  assert.deepEqual(parseMediaFileList(''), { found: 0, files: [] });
  // Missing "found" falls back to the number of parsed items.
  const noHeader = parseMediaFileList('items[0].StartTime=2026-12-27 09:00:00');
  assert.equal(noHeader.found, 1);
  assert.equal(noHeader.files.length, 1);
});

function makeConfig(overrides = {}) {
  return {
    tunnelMode: 'p2p',
    channels: 16,
    nvr: {
      host: '',
      rtspPort: 554,
      httpPort: 80,
      username: 'admin',
      password: 's3cret',
      rtspUsername: '',
      rtspPassword: '',
    },
    tunnel: {
      host: '127.0.0.1',
      rtspLocalPort: 1554,
      httpLocalPort: 18080,
    },
    ...overrides,
  };
}

test('NvrClient builds RTSP URLs for P2P and LAN modes', () => {
  const p2p = new NvrClient(makeConfig());
  assert.equal(p2p.rtspBaseUrl, 'rtsp://127.0.0.1:1554');
  assert.equal(p2p.baseUrl, 'http://127.0.0.1:18080');
  assert.equal(p2p.buildLiveRtspUrl(3, 1), 'rtsp://admin:s3cret@127.0.0.1:1554/cam/realmonitor?channel=3&subtype=1');
  assert.equal(p2p.buildLiveRtspUrl(16, 0), 'rtsp://admin:s3cret@127.0.0.1:1554/cam/realmonitor?channel=16&subtype=0');

  const lan = new NvrClient(
    makeConfig({
      tunnelMode: 'lan',
      nvr: {
        host: '192.168.1.108',
        rtspPort: 554,
        httpPort: 8080,
        username: 'viewer',
        password: 'p@ss word',
        rtspUsername: 'rtsp-user',
        rtspPassword: 'rtsp:pass',
      },
    }),
  );
  assert.equal(lan.rtspBaseUrl, 'rtsp://192.168.1.108:554');
  assert.equal(lan.baseUrl, 'http://192.168.1.108:8080');
  assert.equal(
    lan.buildLiveRtspUrl(1, 1),
    'rtsp://rtsp-user:rtsp%3Apass@192.168.1.108:554/cam/realmonitor?channel=1&subtype=1',
  );
});

test('NvrClient.buildPlaybackRtspUrl formats the Dahua/CP Plus playback query', () => {
  const client = new NvrClient(makeConfig());
  const start = new Date(2026, 11, 27, 9, 5, 7);
  const end = new Date(2026, 11, 27, 10, 0, 0);
  assert.equal(
    client.buildPlaybackRtspUrl(4, start, end),
    'rtsp://admin:s3cret@127.0.0.1:1554/cam/playback?channel=4&subtype=0&starttime=2026_12_27_09_05_07&endtime=2026_12_27_10_00_00',
  );
  assert.equal(
    client.buildPlaybackRtspUrl(2, '2026-12-27 09:05:07', '2026-12-27 10:00:00', { subtype: 1 }),
    'rtsp://admin:s3cret@127.0.0.1:1554/cam/playback?channel=2&subtype=1&starttime=2026_12_27_09_05_07&endtime=2026_12_27_10_00_00',
  );
  assert.throws(
    () => client.buildPlaybackRtspUrl(2, 'bogus', end),
    (err) => err instanceof TypeError,
  );
});

test('NvrClient requires NVR_HOST in LAN mode', () => {
  const lan = new NvrClient(makeConfig({ tunnelMode: 'lan', nvr: { ...makeConfig().nvr, host: '' } }));
  assert.throws(() => lan.baseUrl, (err) => err.code === 'CONFIG');
  assert.throws(() => lan.rtspBaseUrl, (err) => err.code === 'CONFIG');
});
