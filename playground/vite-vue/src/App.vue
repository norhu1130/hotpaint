<script setup lang="ts">
import { ref } from "vue"

const dishes = ["Tomato soup", "Fresh bread"]
const count = ref(0)
</script>

<template>
  <main>
    <h1>Lunch is ready</h1>
    <button @click="count++">Order</button>
    <output>{{ count }}</output>
    <div id="card" class="card">
      <strong>Today</strong>
    </div>
    <ul>
      <li v-for="dish in dishes" :key="dish">{{ dish }}</li>
    </ul>
    <p id="below">Open until three</p>
  </main>
</template>

<style scoped>
.card {
  width: 240px;
  padding: 12px;
  background: #eeeeee;
}
</style>
