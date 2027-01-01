import { expect, it } from 'vitest';
import { folderOf, nameOf } from '../src/log/projects';

it('reads the name and the folder of a project from its path', () => {
  expect([nameOf('D:\\dev\\my-app'), folderOf('D:\\dev\\my-app')]).toEqual(['my-app', 'D:\\dev']);
  expect([nameOf('/home/x/app/'), folderOf('/home/x/app/')]).toEqual(['app', '/home/x']);
  expect([nameOf('/app'), folderOf('/app')]).toEqual(['app', '/']);
});
