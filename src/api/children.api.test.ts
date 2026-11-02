import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import MockAdapter from 'axios-mock-adapter';
import { axiosInstance } from './client';
import { childrenApi } from './children.api';

describe('Child profiles response validation', () => {
  let mock: MockAdapter;

  beforeEach(() => { mock = new MockAdapter(axiosInstance); });
  afterEach(() => { mock.restore(); });

  it('returns the original child list without changing the selected child IDs', async () => {
    const children = [{ id: 'child-1', name: 'Test child', age: 7, language: 'en' }];
    mock.onGet('/users/me/children').reply(200, children);
    await expect(childrenApi.getChildren()).resolves.toEqual(children);
  });

  it('rejects a non-array response before a child picker can call find on it', async () => {
    mock.onGet('/users/me/children').reply(200, { message: 'Unavailable' });
    await expect(childrenApi.getChildren()).rejects.toThrow('Invalid child profiles response');
  });

  it('preserves an empty child list', async () => {
    mock.onGet('/users/me/children').reply(200, []);
    await expect(childrenApi.getChildren()).resolves.toEqual([]);
  });
});