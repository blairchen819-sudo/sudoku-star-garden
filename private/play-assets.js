import { PUBLIC_STAR_ASSETS } from '../dist/play/games-common.js';

export const playAssets = [
  'style.css', 'game.js', 'games-common.js', 'lobby-host.js', 'family.js', 'progress.js', 'puzzles.js',
  'library.js', 'rewards.js', 'reward-view.js', 'dino.js', 'dino-view.js', 'dino-album.js',
  'egg-delivery.js', 'egg-delivery-view.js', 'insect-light.js', 'insect-light-view.js',
  'number-detective.js', 'number-detective-view.js',
  ...PUBLIC_STAR_ASSETS,
  'media/egg/dino.svg', 'media/egg/fern.svg', 'media/egg/nest.svg', 'media/egg/pond.svg', 'media/egg/rocks.svg',
  'media/insect/ladybug.svg', 'media/insect/dragonfly.svg', 'media/insect/bee.svg',
  ...[
    'manifest', 'membership', 'membership6-new', 'warmup', 'easy', 'medium', 'hard', 'easy6', 'medium6', 'hard6',
    'easy6-new', 'medium6-new', 'hard6-new', 'dino-two', 'dino-three', 'dino-wide', 'dino-two-ext', 'dino-three-ext',
    'dino-two-observe', 'dino-three-observe', 'egg-routes', 'insect-sequences', 'detective-questions',
  ].map(name => 'library/' + name + '.js'),
];
