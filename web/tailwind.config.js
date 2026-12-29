/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      boxShadow: {
        comic: "4px 4px 0px 0px #0f172a",
      },
    },
  },
  plugins: [],
};