import axios from "axios";
import { AppConfig, DaemonStatus } from "./types";

const http = axios.create({ baseURL: "/api" });

export const api = {
  async health() {
    const { data } = await http.get("/health");
    return data;
  },
  async getConfig() {
    const { data } = await http.get<AppConfig>("/config");
    return data;
  },
  async saveConfig(config: AppConfig) {
    const { data } = await http.put<AppConfig>("/config", config);
    return data;
  },
  async daemonStatus() {
    const { data } = await http.get<DaemonStatus>("/daemon/status");
    return data;
  },
  async daemonStart() {
    const { data } = await http.post("/daemon/start");
    return data;
  },
  async daemonStop() {
    const { data } = await http.post("/daemon/stop");
    return data;
  },
};
