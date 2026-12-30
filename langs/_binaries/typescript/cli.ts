import { Cli, z } from '../../../src/index.js'

/** The reference of the binary conformance test. Every language has the same CLI. */
const cli = Cli.create('frog', {
  description: 'Jumps between lily pads.',
  version: '1.2.3',
})

cli.command('jump', {
  description: 'Jump to a lily pad',
  args: z.object({ pad: z.string().describe('Lily pad to reach') }),
  options: z.object({ high: z.boolean().optional().describe('Jump higher') }),
  alias: { high: 'H' },
  run: (c) => ({ pad: c.args.pad, height: c.options.high ? 9 : 3 }),
})

cli.command('sink', {
  description: 'Sink a lily pad',
  run: (c) =>
    c.error({ code: 'SUNK', message: 'The lily pad sank', hint: 'Try another one.', exitCode: 3 }),
})

cli.serve()

export default cli
