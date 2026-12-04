import { defineConfig } from '@playwright/test';
export default defineConfig({testDir:'./tests',use:{baseURL:'http://127.0.0.1:5180',viewport:{width:1725,height:890},headless:true},webServer:{command:'VITE_MAST_API=mock npm run dev',url:'http://127.0.0.1:5180',reuseExistingServer:false,timeout:30000}});
