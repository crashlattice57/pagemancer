import { createRoot } from "react-dom/client";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import { Header, Footer } from "./components/Layout";
import Home from "./Home";
import Parks from "./Parks";
import Visit from "./Visit";
import "./style.css";

createRoot(document.getElementById("root")!).render(
  <BrowserRouter>
    <Header />
    <main>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/parks" element={<Parks />} />
        <Route path="/visit" element={<Visit />} />
      </Routes>
    </main>
    <Footer />
  </BrowserRouter>
);
