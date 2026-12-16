import { createApp } from "vue";
import { createRouter, createWebHistory } from "vue-router";
import App from "./App.vue";
import Home from "./Home.vue";
import Parks from "./Parks.vue";
import Visit from "./Visit.vue";
import "./style.css";

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", component: Home },
    { path: "/parks", component: Parks },
    { path: "/visit", component: Visit },
  ],
});

createApp(App).use(router).mount("#root");
