<script lang="ts">
  const dishes = ["Tomato soup", "Fresh bread"]
  let count = $state(0)
</script>

<main>
  <h1>Lunch is ready</h1>
  <button onclick={() => count++}>Order</button>
  <output>{count}</output>
  <div id="card" class="card">
    <strong>Today</strong>
  </div>
  <ul>
    {#each dishes as dish (dish)}
      <li>{dish}</li>
    {/each}
  </ul>
  <p id="below">Open until three</p>
</main>

<style>
  .card {
    width: 240px;
    padding: 12px;
    background: #eeeeee;
  }
</style>
