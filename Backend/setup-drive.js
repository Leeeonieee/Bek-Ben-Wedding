
import dotenv from "dotenv";
import { google } from "googleapis";
import fs from "node:fs/promises";

dotenv.config();

async function setupDrive() {
  try {
    if (!process.env.GOOGLE_REFRESH_TOKEN) {
      throw new Error("Google refresh token is missing from .env");
    }

    if (process.env.GOOGLE_DRIVE_FOLDER_ID) {
      console.log("Wedding folder is already configured.");
      console.log("Folder ID:", process.env.GOOGLE_DRIVE_FOLDER_ID);
      return;
    }

    const auth = new google.auth.OAuth2(
      process.env.GOOGLE_CLIENT_ID,
      process.env.GOOGLE_CLIENT_SECRET,
      process.env.GOOGLE_REDIRECT_URI
    );

    auth.setCredentials({
      refresh_token: process.env.GOOGLE_REFRESH_TOKEN
    });

    const drive = google.drive({
      version: "v3",
      auth
    });

    const folder = await drive.files.create({
      requestBody: {
        name: "Bek & Ben Wedding Photos and Videos",
        mimeType: "application/vnd.google-apps.folder"
      },
      fields: "id,name,webViewLink"
    });

    const envPath = new URL("./.env", import.meta.url);
    let envContent = await fs.readFile(envPath, "utf8");

    envContent = envContent.replace(
      /^GOOGLE_DRIVE_FOLDER_ID=.*$/m,
      ""
    );

    envContent += `\nGOOGLE_DRIVE_FOLDER_ID=${folder.data.id}\n`;

    await fs.writeFile(envPath, envContent, "utf8");

    console.log("\nWedding folder created successfully!");
    console.log("Folder:", folder.data.name);
    console.log("Folder ID:", folder.data.id);
    console.log("Folder link:", folder.data.webViewLink);
    console.log("\nFolder ID saved in your .env file.");

  } catch (error) {
    console.error("Drive setup failed:", error.message);
    process.exitCode = 1;
  }
}

setupDrive();
