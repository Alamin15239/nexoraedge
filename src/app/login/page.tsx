"use client";

import { useEffect } from "react";
import Home from "../page";
import { useApp } from "@/store/app";

export default function LoginPage() {
  useEffect(() => {
    useApp.getState().openAuth("signin");
  }, []);

  return <Home />;
}
