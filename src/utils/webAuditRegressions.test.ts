import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCallRoomName, buildSignalingChannelName } from './webrtcRoom.ts';
import { resolveNotificationRoute } from './notificationRouter.ts';
import { getFriendlyErrorMessage } from './errors.ts';

const SAMPLE_UUID = '12345678-1234-4abc-8def-1234567890ab';

test('WebRTC room & signaling channel preserve dm/channel/mentorship UUID colons for can_access_webrtc_topic RLS', () => {
  assert.equal(buildCallRoomName(SAMPLE_UUID), `dm:${SAMPLE_UUID}`);
  assert.equal(buildCallRoomName(SAMPLE_UUID, 'mentorship'), `mentorship:${SAMPLE_UUID}`);
  assert.equal(buildSignalingChannelName(`dm:${SAMPLE_UUID}`), `webrtc:dm:${SAMPLE_UUID}`);
  assert.equal(buildSignalingChannelName(`mentorship:${SAMPLE_UUID}`), `webrtc:mentorship:${SAMPLE_UUID}`);
  assert.equal(buildSignalingChannelName(`channel:${SAMPLE_UUID}`), `webrtc:channel:${SAMPLE_UUID}`);
  // Arbitrary non-scoped strings are still sanitized
  assert.equal(buildSignalingChannelName('bad:room:name'), 'webrtc:bad_room_name');
});

test('resolveNotificationRoute routes admin posts to /(admin)/post and student /marketplace-mine cleanly', () => {
  assert.equal(
    resolveNotificationRoute(`/post/${SAMPLE_UUID}`, 'system', 'admin'),
    `/(admin)/post/${SAMPLE_UUID}`,
  );
  assert.equal(
    resolveNotificationRoute('/marketplace-mine', 'system', 'student'),
    '/(student)/marketplace-mine',
  );
});

test('getFriendlyErrorMessage never leaks internal Supabase Dashboard instructions and matches password policy', () => {
  const mailerMsg = getFriendlyErrorMessage(new Error('Error sending confirmation email'));
  assert.ok(!/supabase/i.test(mailerMsg), `leaked internal infrastructure wording: ${mailerMsg}`);

  const pwMsg = getFriendlyErrorMessage(new Error('Password should be at least 8 characters'));
  assert.ok(!/symbols/i.test(pwMsg), `outdated password complexity wording: ${pwMsg}`);
  assert.match(pwMsg, /at least 8 characters/i);
});
