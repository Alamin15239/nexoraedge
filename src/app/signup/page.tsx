"use client";

import { useEffect } from "react";
import Home from "../page";
import { useApp } from "@/store/app";

export default function SignupPage() {
  useEffect(() => {
    useApp.getState().openAuth("signup");
  }, []);

  return <Home />;
}
