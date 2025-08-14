// Test script to verify server connection tracking
const axios = require('axios');

const SERVER_URL = 'http://192.168.1.107:3000'; // Update with your server IP

async function testConnections() {
    try {
        console.log('🧪 Testing server connection tracking...\n');
        
        // Test 1: Check initial status
        console.log('1️⃣ Checking initial server status...');
        const statusResponse = await axios.get(`${SERVER_URL}/api/status`);
        console.log('✅ Status:', statusResponse.data);
        
        // Test 2: Register a PowerShell client
        console.log('\n2️⃣ Registering PowerShell client...');
        const registerResponse = await axios.post(`${SERVER_URL}/api/register`, {
            computerName: 'TEST-PC-1',
            type: 'desktop',
            timestamp: new Date().toISOString()
        });
        console.log('✅ Registration:', registerResponse.data);
        
        // Test 3: Check status after registration
        console.log('\n3️⃣ Checking status after registration...');
        const statusAfterReg = await axios.get(`${SERVER_URL}/api/status`);
        console.log('✅ Status after registration:', statusAfterReg.data);
        
        // Test 4: Register the same client again (should update, not duplicate)
        console.log('\n4️⃣ Re-registering same client...');
        const reRegisterResponse = await axios.post(`${SERVER_URL}/api/register`, {
            computerName: 'TEST-PC-1',
            type: 'desktop',
            timestamp: new Date().toISOString()
        });
        console.log('✅ Re-registration:', reRegisterResponse.data);
        
        // Test 5: Check status after re-registration
        console.log('\n5️⃣ Checking status after re-registration...');
        const statusAfterReReg = await axios.get(`${SERVER_URL}/api/status`);
        console.log('✅ Status after re-registration:', statusAfterReReg.data);
        
        // Test 6: Check clients list
        console.log('\n6️⃣ Checking detailed clients list...');
        const clientsResponse = await axios.get(`${SERVER_URL}/api/clients`);
        console.log('✅ Clients:', clientsResponse.data);
        
        console.log('\n🎉 All tests completed successfully!');
        console.log('\n📊 Summary:');
        console.log(`• PowerShell clients: ${statusAfterReReg.data.powerShellDesktops}`);
        console.log(`• Total desktops: ${statusAfterReReg.data.desktopClients}`);
        console.log(`• Mobile clients: ${statusAfterReReg.data.mobileClients}`);
        
    } catch (error) {
        console.error('❌ Test failed:', error.message);
        if (error.response) {
            console.error('Response data:', error.response.data);
        }
    }
}

// Run the test
testConnections();
