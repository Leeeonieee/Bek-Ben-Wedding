
import dotenv from "dotenv";
import db from "./database.js";

dotenv.config();

async function testPersistence() {
  try {
    console.log("Creating a test upload session...");

    const response = await fetch("http://localhost:4000/uploads/create", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        guestName: "Persistence Test Guest",
        fileName: "persistence-test.jpg",
        mimeType: "image/jpeg",
        fileSize: 1024
      })
    });

    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.error || "Upload session creation failed.");
    }

    console.log("Upload session created:", result.uploadId);

    const record = db.prepare(`
      SELECT id, file_name, file_size, next_offset, guest_folder_name
      FROM upload_sessions
      WHERE id = ?
    `).get(result.uploadId);

    if (!record) {
      throw new Error("Upload session was not found in SQLite.");
    }

    console.log("\nSUCCESS! Record saved in SQLite:");
    console.log(record);

    console.log("\nSAVE THIS UPLOAD ID FOR THE NEXT TEST:");
    console.log(result.uploadId);

  } catch (error) {
    console.error("Persistence test failed:", error.message);
    process.exitCode = 1;
  } finally {
    db.close();
  }
}

testPersistence();
