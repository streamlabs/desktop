import test from 'ava';
import { snapMoveAxis, snapResizeAxis } from '../../app/util/editor-snapping';

const all = { ScreenSnapping: true, CenterSnapping: true, SourceSnapping: true };
const sources = { ...all, CenterSnapping: false };
const target = { x: 100, y: 600, width: 80, height: 60 };

test('Source edge and center snapping works across empty space, inside and outside the target', t => {
  const snap = (x: number, width: number) => snapMoveAxis(x, width, 800, 5, [target], 'x', sources);
  t.deepEqual(snap(62, 40), { offset: -2, guide: 100 });
  t.deepEqual(snap(101, 40), { offset: -1, guide: 100 });
  t.deepEqual(snap(141, 40), { offset: -1, guide: 180 });
  t.deepEqual(snap(102, 110), { offset: -2, guide: 100 });
  t.deepEqual(snap(98, 84), { offset: -2, guide: 180 });
  t.deepEqual(snap(122, 40), { offset: -2, guide: 140 });
  t.is(snap(125, 40), undefined);
});

test('Canvas edges and center have independent controls, priority, and exact alignment guides', t => {
  const targets = [{ ...target, x: 3 }];
  t.deepEqual(snapMoveAxis(2, 40, 800, 5, targets, 'x', all), { offset: -2, guide: 0 });
  t.deepEqual(snapMoveAxis(380, 40, 800, 5, [], 'x', all), { offset: 0, guide: 400 });
  t.is(snapMoveAxis(381, 40, 800, 5, [], 'x', sources), undefined);
  t.is(snapMoveAxis(381, 40, 800, 0, [], 'x', all), undefined);
  t.deepEqual(snapMoveAxis(122, 40, 800, 5, [target, { ...target, x: 102 }], 'x', sources), {
    offset: -2,
    guide: 140,
  });
});

test('Canvas resize snaps the movable edge or center while keeping the opposite handle fixed', t => {
  t.deepEqual(snapResizeAxis(100, 0, 100, 2.98, 400, 5, all), { scale: 3, guide: 400 });
  t.deepEqual(snapResizeAxis(100, 0, 100, 2.02, 400, 5, all), { scale: 2, guide: 200 });
  t.deepEqual(snapResizeAxis(150, 1, 100, 1.48, 400, 5, all), { scale: 1.5, guide: 0 });
  t.is(snapResizeAxis(100, 0.5, 100, 1, 400, 5, all), undefined);
});
