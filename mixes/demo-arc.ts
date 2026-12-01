// demo-arc: planned in the Arc.
//
//    1. 01 Silent Treatment (William Orbit Mix) · 114.0 BPM · C (8B)
//    2. 03 Fireball (feat. John Ryan) · 123.0 BPM · F (7B)
//    3. 1-01 Fuck the Pain Away · 131.5 BPM · A (11B)
//    4. 05 All My Friends · 142.5 BPM · A (11B)
//
// Each song's last 32 bars overlap the next song's first 32. The incoming song plays at the
// outgoing song's tempo through the overlap, then returns to its own over the next 16 bars.

import { parallel } from "../packages/core/src/api.ts";
import silentTreatment from "../songs/01 Silent Treatment (William Orbit Mix).m4a";
import fireball from "../songs/03 Fireball (feat. John Ryan).m4a";
import fuckThePainAway from "../songs/1-01 Fuck the Pain Away.m4a";
import allMyFriends from "../songs/05 All My Friends.m4a";

// 1. 01 Silent Treatment (William Orbit Mix)
const silentTreatmentOut = silentTreatment.slice(silentTreatment.bar(-32));
const silentTreatmentDeck = silentTreatment
  .gain(0, silentTreatmentOut.bar(17))
  .gain(-60, silentTreatmentOut.end, "smooth"); // TODO: transition out

// 2. 03 Fireball (feat. John Ryan)
const fireballIn = fireball.slice(fireball.bar(1), fireball.bar(33));
const fireballOut = fireball.slice(fireball.bar(-32));
const fireballDeck = fireball
  .tempo(114, fireballIn.start)
  .tempo(114, fireballIn.end)
  .tempo(123, fireball.bar(49), "linear")
  .gain(-60, fireballIn.start)
  .gain(0, fireballIn.bar(17), "smooth") // TODO: transition in
  .gain(0, fireballOut.bar(17))
  .gain(-60, fireballOut.end, "smooth"); // TODO: transition out

// 3. 1-01 Fuck the Pain Away
const fuckThePainAwayIn = fuckThePainAway.slice(
  fuckThePainAway.bar(1),
  fuckThePainAway.bar(33),
);

const _ = fuckThePainAway
  .slice(fuckThePainAway.bar(1), fuckThePainAway.bar(33))
  .tempo(10, fuckThePainAway.start)
  .tempo(130, fuckThePainAway.bar(2), "smooth")
  .pitch(-36, fuckThePainAway.start)
  .pitch(0, fuckThePainAway.bar(2), "smooth");

const fuckThePainAwayOut = fuckThePainAway.slice(fuckThePainAway.bar(-32));
const fuckThePainAwayDeck = fuckThePainAway
  .tempo(123, fuckThePainAwayIn.start)
  .tempo(123, fuckThePainAwayIn.end)
  .tempo(131.46, fuckThePainAway.bar(49), "linear")
  .gain(-60, fuckThePainAwayIn.start)
  .gain(0, fuckThePainAwayIn.bar(17), "smooth") // TODO: transition in
  .gain(0, fuckThePainAwayOut.bar(17))
  .gain(-60, fuckThePainAwayOut.end, "smooth"); // TODO: transition out

// 4. 05 All My Friends
const allMyFriendsIn = allMyFriends.slice(
  allMyFriends.bar(1),
  allMyFriends.bar(33),
);
const allMyFriendsDeck = allMyFriends
  .tempo(131.46, allMyFriendsIn.start)
  .tempo(131.46, allMyFriendsIn.end)
  .tempo(142.55, allMyFriends.bar(49), "linear")
  .gain(-60, allMyFriendsIn.start)
  .gain(0, allMyFriendsIn.bar(17), "smooth"); // TODO: transition in

export default parallel(
  silentTreatmentDeck,
  fireballDeck.slice(fireballIn.start).startAt(silentTreatmentOut.start),
  fuckThePainAwayDeck.slice(fuckThePainAwayIn.start).startAt(fireballOut.start),
  allMyFriendsDeck
    .slice(allMyFriendsIn.start)
    .startAt(fuckThePainAwayOut.start),
).preview("hi", silentTreatmentDeck.bar(1), silentTreatment.bar(2));
