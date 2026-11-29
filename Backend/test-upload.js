import dotenv from "dotenv";
import { getGuestFolder, createUploadSession } from "./services/googleDrive.js";

dotenv.config();

async function testUpload() {
  try {
    console.log("Testing guest folder creation...");

    const folder = await getGuestFolder("Test Guest");

    console.log("Guest folder ready:", folder.name);

    console.log("Testing Google Drive upload session...");

    const sessionUrl = await createUploadSession({
      folderId: folder.id,
      fileName: "test-file.jpg",
      mimeType: "image/jpeg",
      fileSize: 1024
    });

    console.log("Upload session created successfully!");
    console.log("Google Drive connection and upload preparation are working.");

  } catch (error) {
    console.error("Test failed:", error.message);
  }
}

testUpload();