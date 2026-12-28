import test from 'node:test'
import assert from 'node:assert/strict'
import { sandbox } from './helpers.mjs'

test('parallel saves to a database that does not exist lose nothing, 10 times', async () => {
  for (let round = 0; round < 10; round++) {
    const { recall } = sandbox()
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => recall(['add', `entry ${i}`])))
    assert.deepEqual(results.filter(result => result.code !== 0), [])
    assert.equal((await recall.json('list')).length, 20)
  }
})
