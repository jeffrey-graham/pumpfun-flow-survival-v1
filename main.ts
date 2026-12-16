// Entrypoint for FlowSurvivalVelocityBot on agent-fun/replay/v2 (pumpfun-replay/v2).
import { runBot } from './vendor/makefun-bot.ts';
import { FlowSurvivalVelocityBot } from './strategy.ts';

const bot = new FlowSurvivalVelocityBot();

await runBot({
  onHello(state) {
    bot.onHello(state);
  },
  onBatch(state, batch) {
    return bot.onBatch(state, batch);
  },
});
