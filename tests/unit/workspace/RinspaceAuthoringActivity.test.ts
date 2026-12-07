// SPDX-License-Identifier: AGPL-3.0-or-later
import { RinspaceAuthoringActivity } from '@extras/workspace/rinspace/RinspaceAuthoringActivity';

test('serializes a Lin task and publishing for one workspace without blocking another', () => {
  const activity = new RinspaceAuthoringActivity();
  const finishLin = activity.acquire('one');
  expect(() => activity.acquire('one')).toThrow('Wait');
  const finishOther = activity.acquire('two');
  finishLin();
  const finishPublication = activity.acquire('one');
  finishLin(); // A stale cleanup must not unlock the newer operation.
  expect(() => activity.acquire('one')).toThrow('Wait');
  finishPublication();
  expect(() => activity.acquire('one')).not.toThrow();
  finishOther();
});
