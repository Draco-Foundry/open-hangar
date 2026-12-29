<script>
  // The cart guard's question (./cart-confirm.svelte.js): Add or Not Now for a Haul of
  // more than one item that one of our pages asked for.
  import { t } from './copy.js';
  import { cart, cartAnswer } from './cart-confirm.svelte.js';
</script>

{#if cart.ask}
  <div class="bp-note" id="bp-cart" role="dialog" aria-labelledby="bp-cart-h">
    <b id="bp-cart-h">{t('cart.title', cart.ask)}</b>
    <p>{t('cart.body', cart.ask)}</p>
    <p>{t('cart.check')}</p>
    <div class="bp-row">
      <button type="button" class="bp-btn" id="bp-cart-no" onclick={() => cartAnswer(false)}
        >{t('cart.no')}</button
      >
      <button
        type="button"
        class="bp-btn primary"
        id="bp-cart-yes"
        onclick={() => cartAnswer(true)}>{t('cart.yes')}</button
      >
    </div>
  </div>
{/if}
