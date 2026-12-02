import { importFixtures } from './fixtures.mjs';

if (!process.argv[2]) throw new Error('Specify a fixture output directory');
importFixtures(process.argv[2]);
