// The automation banner's two typefaces, fitted to Stav's reference picture: Poppins 700 for the AUTOMATION badge and
// the headline, Inter Tight for everything else. Self-hosted by next/font (served with the site, no Google request
// from the browser), and only the weights the banner uses.
import { Inter_Tight, Poppins } from "next/font/google";

export const bannerPoppins = Poppins({ weight: "700", subsets: ["latin"], display: "swap", variable: "--bvb-poppins" });
export const bannerInterTight = Inter_Tight({ weight: ["500", "600", "700"], subsets: ["latin"], display: "swap", variable: "--bvb-inter-tight" });
